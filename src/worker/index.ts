import { Hono } from "hono";
import {
  BANKS,
  type BankCode,
  type BarkChannelConfig,
  type ChannelType,
  type NotifyHubChannelConfig,
  type RateField,
  type RuleOperator,
  type SmtpChannelConfig,
  type TriggerMode,
} from "../shared/types";
import {
  createChannelRow,
  createRule,
  deleteChannelRow,
  deleteRule,
  get30DaySpreadStats,
  get30DayStats,
  getChannelRowById,
  getLatestRates,
  getLatestReferenceRates,
  getRateHistory,
  getReferenceRateHistory,
  getSourceStatuses,
  listAlertLogs,
  listChannels,
  listRules,
  mapChannelRowToView,
  pruneOldRates,
  updateChannelRow,
  updateChannelTestResult,
  updateRule,
  type UpsertRuleInput,
} from "./db/repository";
import { parseRuleThreshold } from "./engine/evaluator";
import { dispatchToChannel, runSyncAndEvaluate } from "./engine/sync";
import type { WorkerEnv } from "./env";
import {
  SESSION_COOKIE_NAME,
  authenticateRequest,
  createSessionToken,
  getSessionSecret,
  isPasswordConfigured,
} from "./lib/auth";
import { encryptSecret, timingSafeEqualString } from "./lib/crypto";
import { shouldRunDailyPrune, verifyCronRequest } from "./lib/cronAuth";
import { validateBarkConfig } from "./notifiers/bark";
import { validateNotifyHubConfig } from "./notifiers/notifyHub";
import { validateSmtpConfig } from "./notifiers/smtp";

const VALID_BANKS = new Set<BankCode>(["boc", "cib", "cib_global"]);
const VALID_FIELDS = new Set<RateField>([
  "spot_buy",
  "cash_buy",
  "spot_sell",
  "cash_sell",
  "middle_rate",
]);
const VALID_OPERATORS = new Set<RuleOperator>([
  "gte",
  "lte",
  "pct_up",
  "pct_down",
  "low_30d",
]);
const VALID_MODES = new Set<TriggerMode>(["cooldown", "edge"]);
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function parseRulePayload(body: Record<string, unknown>): UpsertRuleInput {
  const name = String(body.name ?? "").trim();
  if (!name || name.length > 80) {
    throw new Error("规则名称不能为空且不超过 80 个字符");
  }

  const bank = String(body.bank ?? "") as BankCode;
  if (!VALID_BANKS.has(bank)) {
    throw new Error("不支持的银行渠道");
  }

  const currency = String(body.currency ?? "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new Error("币种必须是 3 位 ISO 代码（如 USD、JPY、HKD）");
  }

  const rateField = String(body.rateField ?? "") as RateField;
  if (!VALID_FIELDS.has(rateField)) {
    throw new Error("不支持的牌价口径");
  }

  const operator = String(body.operator ?? "") as RuleOperator;
  if (!VALID_OPERATORS.has(operator)) {
    throw new Error("不支持的触发条件");
  }

  const threshold = parseRuleThreshold(operator, body.threshold);

  const triggerMode = String(body.triggerMode ?? "cooldown") as TriggerMode;
  if (!VALID_MODES.has(triggerMode)) {
    throw new Error("不支持的触发模式");
  }

  const cooldownMinutes = Math.round(Number(body.cooldownMinutes ?? 60));
  if (!Number.isFinite(cooldownMinutes) || cooldownMinutes < 5 || cooldownMinutes > 10080) {
    throw new Error("冷却时间需在 5 至 10080 分钟之间");
  }

  const quietStart = body.quietStart ? String(body.quietStart).trim() : null;
  const quietEnd = body.quietEnd ? String(body.quietEnd).trim() : null;
  if ((quietStart && !quietEnd) || (!quietStart && quietEnd)) {
    throw new Error("静默开始时间与结束时间需同时填写或同时留空");
  }
  if (quietStart && (!TIME_RE.test(quietStart) || !TIME_RE.test(quietEnd!))) {
    throw new Error("静默时间格式必须为 HH:MM（如 23:00）");
  }

  const timezone = String(body.timezone ?? "Asia/Shanghai").trim() || "Asia/Shanghai";
  const channelIds = Array.isArray(body.channelIds)
    ? body.channelIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    : [];
  const enabled = body.enabled !== false;
  const dedupSamePrice = body.dedupSamePrice !== false;

  return {
    name,
    bank,
    currency,
    rateField,
    operator,
    threshold,
    triggerMode,
    cooldownMinutes,
    quietStart,
    quietEnd,
    timezone,
    channelIds,
    enabled,
    dedupSamePrice,
  };
}

function validateChannelPayload(
  type: ChannelType,
  rawConfig: Record<string, unknown>,
): BarkChannelConfig | SmtpChannelConfig | NotifyHubChannelConfig {
  if (type === "bark") {
    const config: BarkChannelConfig = {
      serverUrl: String(rawConfig.serverUrl ?? "https://api.day.app").trim(),
      group: rawConfig.group ? String(rawConfig.group).trim() : "FX-Monitor",
      sound: rawConfig.sound ? String(rawConfig.sound).trim() : undefined,
      icon: rawConfig.icon ? String(rawConfig.icon).trim() : undefined,
      level:
        rawConfig.level === "timeSensitive" || rawConfig.level === "passive"
          ? rawConfig.level
          : "active",
      dashboardUrl: rawConfig.dashboardUrl
        ? String(rawConfig.dashboardUrl).trim()
        : undefined,
    };
    validateBarkConfig(config);
    return config;
  }

  if (type === "smtp") {
    const rawTo = Array.isArray(rawConfig.to)
      ? rawConfig.to.map((v) => String(v).trim()).filter(Boolean)
      : String(rawConfig.to ?? "")
          .split(/[,;\n]/)
          .map((v) => v.trim())
          .filter(Boolean);

    const config: SmtpChannelConfig = {
      host: String(rawConfig.host ?? "").trim(),
      port: Number(rawConfig.port ?? 465),
      secureMode:
        rawConfig.secureMode === "starttls" ? "starttls" : "implicit_tls",
      username: String(rawConfig.username ?? "").trim(),
      from: String(rawConfig.from ?? "").trim(),
      to: rawTo,
      dashboardUrl: rawConfig.dashboardUrl
        ? String(rawConfig.dashboardUrl).trim()
        : undefined,
    };
    validateSmtpConfig(config);
    return config;
  }

  if (type === "notify_hub") {
    const mode = rawConfig.mode === "http" ? "http" : "service_binding";
    const rawLevel = String(rawConfig.level ?? "normal");
    const level: NotifyHubChannelConfig["level"] =
      rawLevel === "time_sensitive" ||
      rawLevel === "silent" ||
      rawLevel === "sync_only"
        ? rawLevel
        : "normal";

    const config: NotifyHubChannelConfig = {
      mode,
      serverUrl:
        mode === "http" && rawConfig.serverUrl
          ? String(rawConfig.serverUrl).trim()
          : undefined,
      topic: String(rawConfig.topic ?? "fx-monitor").trim(),
      topicName: rawConfig.topicName
        ? String(rawConfig.topicName).trim()
        : undefined,
      level,
      waitForDispatch: rawConfig.waitForDispatch !== false,
      dashboardUrl: rawConfig.dashboardUrl
        ? String(rawConfig.dashboardUrl).trim()
        : undefined,
    };
    validateNotifyHubConfig(config);
    return config;
  }

  throw new Error("推送通道类型仅支持 bark、smtp 或 notify_hub");
}

function rangeToSinceIso(range: string): string {
  const now = Date.now();
  const hoursMap: Record<string, number> = {
    "24h": 24,
    "7d": 24 * 7,
    "30d": 24 * 30,
    "90d": 24 * 90,
  };
  const hours = hoursMap[range] ?? 24 * 7;
  return new Date(now - hours * 3600 * 1000).toISOString();
}

const app = new Hono<{ Bindings: WorkerEnv }>();

app.get("/api/health", (c) => c.json({ ok: true }));

app.get("/api/auth/me", async (c) => {
  const auth = await authenticateRequest(c.req.raw, c.env);
  return c.json({
    authenticated: auth.authenticated,
    method: auth.method,
    email: auth.email,
    accessEnabled: auth.accessEnabled,
    passwordEnabled: auth.passwordEnabled,
    authConfigured: auth.authConfigured,
  });
});

app.post("/api/auth/login", async (c) => {
  if (!isPasswordConfigured(c.env)) {
    return c.json(
      { error: "未启用密码登录，请通过 Cloudflare Access 登录" },
      400,
    );
  }

  const body = (await c.req.json().catch(() => ({}))) as { password?: string };
  const provided = typeof body.password === "string" ? body.password : "";
  const expected = c.env.ADMIN_PASSWORD!.trim();

  const matches = await timingSafeEqualString(provided, expected);
  if (!matches) {
    return c.json({ error: "管理密码不正确" }, 401);
  }

  const secret = getSessionSecret(c.env);
  const token = await createSessionToken("admin", secret);
  const isHttps = new URL(c.req.url).protocol === "https:";
  const cookieAttrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${7 * 24 * 3600}`,
    ...(isHttps ? ["Secure"] : []),
  ];

  c.header("Set-Cookie", cookieAttrs.join("; "));
  return c.json({ ok: true });
});

app.post("/api/auth/logout", (c) => {
  const isHttps = new URL(c.req.url).protocol === "https:";
  const cookieAttrs = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    "Max-Age=0",
    ...(isHttps ? ["Secure"] : []),
  ];
  c.header("Set-Cookie", cookieAttrs.join("; "));
  return c.json({ ok: true });
});

app.post("/api/cron/sync", async (c) => {
  const auth = await verifyCronRequest(c.req.raw, c.env.CRON_SECRET);
  if (!auth.configured) {
    return c.json({ error: "CRON_SECRET secret is not configured" }, 503);
  }
  if (!auth.authorized) {
    return c.json({ error: "Unauthorized cron token" }, 401);
  }

  const url = new URL(c.req.url);
  const summary = await runSyncAndEvaluate(c.env, {
    dashboardOrigin: url.origin,
  });

  const forcePrune = url.searchParams.get("prune") === "1";
  let prunedRates = 0;
  if (shouldRunDailyPrune(new Date(), forcePrune)) {
    const retentionDays = Number(c.env.RETENTION_DAYS ?? "90") || 90;
    prunedRates = await pruneOldRates(c.env.DB, retentionDays);
    console.log(
      JSON.stringify({
        event: "fx_rates_pruned",
        retentionDays,
        deleted: prunedRates,
      }),
    );
  }

  return c.json({ ok: true, ...summary, prunedRates });
});

// Protect all other /api/* routes (fail closed when auth is unconfigured)
app.use("/api/*", async (c, next) => {
  const path = new URL(c.req.url).pathname;
  if (
    path === "/api/health" ||
    path === "/api/auth/me" ||
    path === "/api/auth/login" ||
    path === "/api/auth/logout" ||
    path === "/api/cron/sync"
  ) {
    return next();
  }

  const auth = await authenticateRequest(c.req.raw, c.env);
  if (!auth.authConfigured) {
    return c.json(
      {
        error:
          "认证尚未配置：请配置 Cloudflare Access (CF_ACCESS_TEAM_DOMAIN + CF_ACCESS_AUD) 或设置 ADMIN_PASSWORD Secret。",
      },
      503,
    );
  }
  if (!auth.authenticated) {
    return c.json({ error: "请先登录" }, 401);
  }
  return next();
});

app.get("/api/rates/latest", async (c) => {
  const [rates, sources, stats30d, referenceRates, spreadStats30d] =
    await Promise.all([
      getLatestRates(c.env.DB),
      getSourceStatuses(c.env.DB),
      get30DayStats(c.env.DB),
      getLatestReferenceRates(c.env.DB),
      get30DaySpreadStats(c.env.DB),
    ]);
  return c.json({
    banks: BANKS,
    sources,
    rates,
    stats30d,
    referenceRates,
    spreadStats30d,
  });
});

app.get("/api/rates/history", async (c) => {
  const bank = (c.req.query("bank") ?? "boc") as BankCode;
  const currency = (c.req.query("currency") ?? "USD").toUpperCase();
  const range = c.req.query("range") ?? "7d";

  if (!VALID_BANKS.has(bank)) {
    return c.json({ error: "不支持的银行参数" }, 400);
  }
  if (!/^[A-Z]{3}$/.test(currency)) {
    return c.json({ error: "无效币种代码" }, 400);
  }

  const sinceIso = rangeToSinceIso(range);
  const sinceDate = sinceIso.slice(0, 10);
  const [history, referenceHistory] = await Promise.all([
    getRateHistory(c.env.DB, {
      bank,
      currency,
      sinceIso,
    }),
    getReferenceRateHistory(c.env.DB, {
      currency,
      sinceDate,
    }),
  ]);
  return c.json({ bank, currency, range, history, referenceHistory });
});

app.post("/api/rates/refresh", async (c) => {
  const origin = new URL(c.req.url).origin;
  const summary = await runSyncAndEvaluate(c.env, { dashboardOrigin: origin });
  return c.json(summary);
});

app.get("/api/rules", async (c) => {
  const rules = await listRules(c.env.DB);
  return c.json({ rules });
});

app.post("/api/rules", async (c) => {
  try {
    const body = (await c.req.json()) as Record<string, unknown>;
    const input = parseRulePayload(body);
    const rule = await createRule(c.env.DB, input);
    return c.json({ rule }, 201);
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : "创建规则失败" },
      400,
    );
  }
});

app.put("/api/rules/:id", async (c) => {
  try {
    const id = c.req.param("id");
    const body = (await c.req.json()) as Record<string, unknown>;
    const input = parseRulePayload(body);
    const rule = await updateRule(c.env.DB, id, input);
    if (!rule) return c.json({ error: "规则不存在" }, 404);
    return c.json({ rule });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : "更新规则失败" },
      400,
    );
  }
});

app.delete("/api/rules/:id", async (c) => {
  const deleted = await deleteRule(c.env.DB, c.req.param("id"));
  if (!deleted) return c.json({ error: "规则不存在" }, 404);
  return c.json({ ok: true });
});

app.get("/api/channels", async (c) => {
  const rows = await listChannels(c.env.DB);
  return c.json({ channels: rows.map(mapChannelRowToView) });
});

app.post("/api/channels", async (c) => {
  try {
    const encryptionKey = c.env.ENCRYPTION_KEY?.trim();
    if (!encryptionKey || encryptionKey.length < 16) {
      return c.json(
        { error: "服务端未配置 ENCRYPTION_KEY Secret（至少 16 位）" },
        500,
      );
    }

    const body = (await c.req.json()) as Record<string, unknown>;
    const name = String(body.name ?? "").trim();
    if (!name || name.length > 60) {
      throw new Error("通道名称不能为空且不超过 60 个字符");
    }
    const type = String(body.type ?? "") as ChannelType;
    const config = validateChannelPayload(
      type,
      (body.config ?? {}) as Record<string, unknown>,
    );
    const secretPlain = String(body.secret ?? "").trim();
    if (!secretPlain) {
      throw new Error(
        type === "bark"
          ? "请填写 Bark Device Key"
          : type === "notify_hub"
            ? "请填写 notify-hub Push Token（需具备 push 权限）"
            : "请填写 SMTP 密码或授权码",
      );
    }

    const encrypted = await encryptSecret(secretPlain, encryptionKey);
    const row = await createChannelRow(c.env.DB, {
      name,
      type,
      configJson: JSON.stringify(config),
      secretCiphertext: encrypted.ciphertext,
      secretIv: encrypted.iv,
      enabled: body.enabled !== false,
    });
    return c.json({ channel: mapChannelRowToView(row) }, 201);
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : "创建推送通道失败" },
      400,
    );
  }
});

app.put("/api/channels/:id", async (c) => {
  try {
    const id = c.req.param("id");
    const existing = await getChannelRowById(c.env.DB, id);
    if (!existing) return c.json({ error: "推送通道不存在" }, 404);

    const body = (await c.req.json()) as Record<string, unknown>;
    const name = String(body.name ?? "").trim();
    if (!name || name.length > 60) {
      throw new Error("通道名称不能为空且不超过 60 个字符");
    }
    const config = validateChannelPayload(
      existing.type,
      (body.config ?? {}) as Record<string, unknown>,
    );

    let secretCiphertext = existing.secret_ciphertext;
    let secretIv = existing.secret_iv;
    const newSecret = typeof body.secret === "string" ? body.secret.trim() : "";
    if (newSecret) {
      const encryptionKey = c.env.ENCRYPTION_KEY?.trim();
      if (!encryptionKey || encryptionKey.length < 16) {
        return c.json(
          { error: "服务端未配置 ENCRYPTION_KEY Secret（至少 16 位）" },
          500,
        );
      }
      const encrypted = await encryptSecret(newSecret, encryptionKey);
      secretCiphertext = encrypted.ciphertext;
      secretIv = encrypted.iv;
    }

    const updated = await updateChannelRow(c.env.DB, id, {
      name,
      configJson: JSON.stringify(config),
      secretCiphertext,
      secretIv,
      enabled: body.enabled !== false,
    });
    return c.json({ channel: mapChannelRowToView(updated!) });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : "更新推送通道失败" },
      400,
    );
  }
});

app.delete("/api/channels/:id", async (c) => {
  const deleted = await deleteChannelRow(c.env.DB, c.req.param("id"));
  if (!deleted) return c.json({ error: "推送通道不存在" }, 404);
  return c.json({ ok: true });
});

app.post("/api/channels/:id/test", async (c) => {
  const id = c.req.param("id");
  const channel = await getChannelRowById(c.env.DB, id);
  if (!channel) return c.json({ error: "推送通道不存在" }, 404);

  const encryptionKey = c.env.ENCRYPTION_KEY?.trim();
  if (!encryptionKey) {
    return c.json({ error: "服务端未配置 ENCRYPTION_KEY Secret" }, 500);
  }

  const origin = new URL(c.req.url).origin;
  const nowStr = new Date().toISOString().replace("T", " ").slice(0, 19);

  try {
    await dispatchToChannel(
      channel,
      {
        title: `[测试推送] 银行结售汇监控 (${channel.name})`,
        body: `这是一条来自 Bank FX Monitor 的测试通知。\n通道类型：${channel.type.toUpperCase()}\n发送时间：${nowStr} UTC`,
        bankName: "测试通道",
        currency: "USD",
        currencyName: "美元",
        rateFieldLabel: "现汇卖出价（测试）",
        actualValue: 667.645,
        thresholdText: "测试推送验证",
        publishedAt: `${nowStr} UTC`,
        dashboardUrl: origin,
      },
      encryptionKey,
      c.env.NOTIFY_HUB,
    );
    await updateChannelTestResult(c.env.DB, id, "ok", null);
    return c.json({ ok: true, message: "测试推送已发送" });
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    await updateChannelTestResult(c.env.DB, id, "error", errorMsg);
    return c.json({ ok: false, error: errorMsg }, 502);
  }
});

app.get("/api/logs/alerts", async (c) => {
  const limit = Number(c.req.query("limit") ?? 100);
  const logs = await listAlertLogs(c.env.DB, limit);
  return c.json({ logs });
});

export default {
  fetch: app.fetch,
  async scheduled(
    controller: ScheduledController,
    env: WorkerEnv,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(
      (async () => {
        await runSyncAndEvaluate(env);
        if (shouldRunDailyPrune(new Date(), controller.cron === "0 3 * * *")) {
          const retentionDays = Number(env.RETENTION_DAYS ?? "90") || 90;
          const deleted = await pruneOldRates(env.DB, retentionDays);
          console.log(
            JSON.stringify({
              event: "fx_rates_pruned",
              retentionDays,
              deleted,
            }),
          );
        }
      })(),
    );
  },
} satisfies ExportedHandler<WorkerEnv>;
