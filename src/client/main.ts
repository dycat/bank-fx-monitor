import {
  BANKS,
  BANK_LIST,
  DEFAULT_CURRENCIES,
  OPERATOR_LABELS,
  RATE_FIELD_LABELS,
  type AlertLogEntry,
  type BankCode,
  type BarkChannelConfig,
  type ChannelType,
  type FxRateRecord,
  type MonitorRule,
  type NotificationChannelView,
  type RateField,
  type RuleOperator,
  type SmtpChannelConfig,
  type SourceStatus,
  type TriggerMode,
} from "../shared/types";
import { api, ApiError, type AuthMeResponse } from "./api";
import { renderHistorySvg } from "./chart";

type PageKey = "dashboard" | "rules" | "channels" | "logs";

interface AppState {
  auth: AuthMeResponse | null;
  page: PageKey;
  loading: boolean;
  refreshing: boolean;
  unitDivisor: 1 | 100;
  selectedCurrency: string;
  searchQuery: string;
  chartBank: BankCode;
  chartRange: "24h" | "7d" | "30d" | "90d";
  sources: SourceStatus[];
  rates: FxRateRecord[];
  history: FxRateRecord[];
  rules: MonitorRule[];
  channels: NotificationChannelView[];
  logs: AlertLogEntry[];
  testingChannelId: string | null;
}

const state: AppState = {
  auth: null,
  page: "dashboard",
  loading: true,
  refreshing: false,
  unitDivisor: 1,
  selectedCurrency: "USD",
  searchQuery: "",
  chartBank: "cib_global",
  chartRange: "7d",
  sources: [],
  rates: [],
  history: [],
  rules: [],
  channels: [],
  logs: [],
  testingChannelId: null,
};

function escapeHtml(text: unknown): string {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showToast(message: string, variant: "info" | "ok" | "error" = "info"): void {
  const region = document.getElementById("toast-region");
  if (!region) return;
  const el = document.createElement("div");
  el.className = `toast ${variant === "ok" ? "toast-ok" : variant === "error" ? "toast-error" : ""}`;
  el.textContent = message;
  region.appendChild(el);
  window.setTimeout(() => {
    el.remove();
  }, 4500);
}

function formatRate(val: number | null | undefined, divisor: number): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  const scaled = val / divisor;
  return divisor === 1 ? scaled.toFixed(4).replace(/0+$/, "").replace(/\.$/, "") : scaled.toFixed(4);
}

function formatIsoLocal(iso: string | null | undefined): string {
  if (!iso) return "尚未记录";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    hour12: false,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function attachLightDismissFallback(dialog: HTMLDialogElement): void {
  if ("closedBy" in HTMLDialogElement.prototype) return;
  const isOutside = (e: PointerEvent) => {
    const r = dialog.getBoundingClientRect();
    return (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    );
  };
  let pressedOutside = false;
  dialog.addEventListener("pointerdown", (e) => {
    pressedOutside = isOutside(e);
  });
  dialog.addEventListener("pointerup", (e) => {
    if (pressedOutside && isOutside(e)) dialog.close();
  });
}

async function loadAllData(): Promise<void> {
  const [latestRes, rulesRes, channelsRes, logsRes] = await Promise.all([
    api.getLatestRates(),
    api.listRules(),
    api.listChannels(),
    api.listAlertLogs(100),
  ]);
  state.sources = latestRes.sources;
  state.rates = latestRes.rates;
  state.rules = rulesRes.rules;
  state.channels = channelsRes.channels;
  state.logs = logsRes.logs;

  await loadHistory();
}

async function loadHistory(): Promise<void> {
  try {
    const res = await api.getHistory(
      state.chartBank,
      state.selectedCurrency,
      state.chartRange,
    );
    state.history = res.history;
  } catch {
    state.history = [];
  }
}

function getAvailableCurrencies(): string[] {
  const seen = new Set<string>(DEFAULT_CURRENCIES);
  for (const rate of state.rates) {
    seen.add(rate.currency);
  }
  return Array.from(seen);
}

function getCurrencyName(code: string): string {
  const match = state.rates.find((r) => r.currency === code);
  if (match) return match.currencyName;
  const names: Record<string, string> = {
    USD: "美元",
    HKD: "港币",
    JPY: "日元",
    EUR: "欧元",
    GBP: "英镑",
    AUD: "澳大利亚元",
    CAD: "加拿大元",
    SGD: "新加坡元",
    CHF: "瑞士法郎",
    NZD: "新西兰元",
  };
  return names[code] ?? code;
}

function findQuote(bank: BankCode, currency: string): FxRateRecord | undefined {
  return state.rates.find((r) => r.bank === bank && r.currency === currency);
}

function renderAuthScreen(): string {
  const auth = state.auth!;

  if (!auth.authConfigured) {
    return `
      <main class="auth-screen">
        <section class="auth-card" aria-labelledby="setup-title">
          <h1 id="setup-title">认证尚未配置</h1>
          <p>为保护您的监控规则与 Bark / SMTP 推送凭据，本系统默认开启强认证（Fail-Closed）。请任选以下方式完成配置后刷新页面：</p>
          <p><strong>方式 1（推荐）：Cloudflare Access</strong></p>
          <div class="code-block">CF_ACCESS_TEAM_DOMAIN=https://&lt;your-team&gt;.cloudflareaccess.com
CF_ACCESS_AUD=&lt;your-application-aud-tag&gt;</div>
          <p style="margin-top:1rem;"><strong>方式 2：内置管理密码</strong></p>
          <div class="code-block">npx wrangler secret put ADMIN_PASSWORD --name bank-fx-monitor
npx wrangler secret put ENCRYPTION_KEY --name bank-fx-monitor</div>
        </section>
      </main>
    `;
  }

  if (!auth.passwordEnabled && auth.accessEnabled) {
    return `
      <main class="auth-screen">
        <section class="auth-card" aria-labelledby="access-title">
          <h1 id="access-title">请通过 Cloudflare Access 登录</h1>
          <p>当前实例已启用 Cloudflare Access 零信任认证，但未检测到有效的 Access JWT 令牌。请确认访问域名已在 Cloudflare Zero Trust Access 中受保护，或刷新页面重新认证。</p>
          <button type="button" class="btn btn-primary" id="btn-reload-access">重新验证</button>
        </section>
      </main>
    `;
  }

  return `
    <main class="auth-screen">
      <section class="auth-card" aria-labelledby="login-title">
        <h1 id="login-title">银行结售汇价格监控</h1>
        <p>支持中国银行、兴业银行与兴业寰宇人生卡实时比价与预警推送。</p>
        <form id="login-form" class="form-stack" method="post" novalidate>
          <div class="field">
            <label for="admin-password">管理密码 <span aria-hidden="true">*</span></label>
            <div class="password-wrap">
              <input
                id="admin-password"
                name="password"
                type="password"
                autocomplete="current-password"
                required
                autofocus
              />
              <button
                type="button"
                id="toggle-login-pwd"
                class="btn"
                aria-pressed="false"
                aria-label="显示密码"
              >显示</button>
            </div>
            <span id="login-error" class="field-error" role="alert"></span>
          </div>
          <button type="submit" class="btn btn-primary" id="login-submit">登录看板</button>
        </form>
      </section>
    </main>
  `;
}

function renderDashboard(): string {
  const unitLabel = state.unitDivisor === 1 ? "每 100 外币" : "每 1 外币";
  const currencies = getAvailableCurrencies();
  const selCode = state.selectedCurrency;
  const selName = getCurrencyName(selCode);

  const selectedQuotes = BANK_LIST.map((b) => ({
    meta: b,
    quote: findQuote(b.code, selCode),
  }));

  const validSpotBuys = selectedQuotes
    .map((x) => x.quote?.spotBuy)
    .filter((v): v is number => typeof v === "number");
  const validSpotSells = selectedQuotes
    .map((x) => x.quote?.spotSell)
    .filter((v): v is number => typeof v === "number");
  const bestSpotBuy = validSpotBuys.length ? Math.max(...validSpotBuys) : null;
  const bestSpotSell = validSpotSells.length ? Math.min(...validSpotSells) : null;

  const cibQ = findQuote("cib", selCode);
  const cibGlobalQ = findQuote("cib_global", selCode);
  let savingsHtml = "";
  if (
    cibQ?.spotSell &&
    cibGlobalQ?.spotSell &&
    cibQ?.spotBuy &&
    cibGlobalQ?.spotBuy
  ) {
    const buyDiffPer10k = ((cibGlobalQ.spotBuy - cibQ.spotBuy) * 100).toFixed(2);
    const sellDiffPer10k = ((cibQ.spotSell - cibGlobalQ.spotSell) * 100).toFixed(2);
    savingsHtml = `
      <div class="savings-banner">
        兴业寰宇人生卡（5 折点差优惠）测算：每 10,000 ${escapeHtml(selCode)} 购汇约省 <span class="num">¥${escapeHtml(sellDiffPer10k)}</span>，结汇约多得 <span class="num">¥${escapeHtml(buyDiffPer10k)}</span>（对比兴业标准挂牌价）
      </div>
    `;
  }

  const sourceStrip = state.sources
    .map((src) => {
      const meta = BANKS[src.bank];
      const badgeClass =
        src.status === "ok"
          ? "badge-ok"
          : src.status === "error"
            ? "badge-error"
            : "badge-neutral";
      const badgeLabel =
        src.status === "ok"
          ? "正常"
          : src.status === "error"
            ? "抓取异常"
            : "未抓取";
      return `
        <article class="source-card">
          <div class="source-top">
            <span class="source-name">${escapeHtml(meta.name)}</span>
            <span class="badge ${badgeClass}">${badgeLabel}</span>
          </div>
          <div class="source-meta">
            <span>牌价发布：<span class="num">${escapeHtml(src.lastPublishedAt || "—")}</span></span>
            <span>币种：<span class="num">${src.rowCount}</span></span>
            <span>耗时：<span class="num">${src.latencyMs}ms</span></span>
          </div>
          ${src.lastError ? `<div class="field-error">${escapeHtml(src.lastError)}</div>` : ""}
        </article>
      `;
    })
    .join("");

  const cardsHtml = selectedQuotes
    .map(({ meta, quote }) => {
      const isBestBuy =
        bestSpotBuy !== null && quote?.spotBuy === bestSpotBuy;
      const isBestSell =
        bestSpotSell !== null && quote?.spotSell === bestSpotSell;

      return `
        <article class="quote-card">
          <div class="quote-card-head">
            <h3 class="quote-card-title">${escapeHtml(meta.name)}</h3>
            <span class="badge ${meta.code === "cib_global" ? "badge-warn" : "badge-neutral"}">
              ${meta.code === "cib_global" ? "5折点差测算" : escapeHtml(meta.shortName)}
            </span>
          </div>
          <div class="quote-metrics">
            <div class="metric-box">
              <span class="metric-label">
                <span>现汇买入（结汇）</span>
                ${isBestBuy ? `<span class="badge badge-ok">最高</span>` : ""}
              </span>
              <span class="metric-value num">${formatRate(quote?.spotBuy, state.unitDivisor)}</span>
              <span class="metric-sub">现钞买：<span class="num">${formatRate(quote?.cashBuy, state.unitDivisor)}</span></span>
            </div>
            <div class="metric-box">
              <span class="metric-label">
                <span>现汇卖出（购汇）</span>
                ${isBestSell ? `<span class="badge badge-ok">最低</span>` : ""}
              </span>
              <span class="metric-value num">${formatRate(quote?.spotSell, state.unitDivisor)}</span>
              <span class="metric-sub">现钞卖：<span class="num">${formatRate(quote?.cashSell, state.unitDivisor)}</span></span>
            </div>
          </div>
          <div class="source-meta">
            <span>中间/折算：<span class="num">${formatRate(quote?.middleRate, state.unitDivisor)}</span></span>
            <span>时间：<span class="num">${escapeHtml(quote?.publishedAt || "暂无")}</span></span>
          </div>
        </article>
      `;
    })
    .join("");

  const matchingRulesForChart = state.rules.filter(
    (r) => r.bank === state.chartBank && r.currency === selCode,
  );
  const chartSvg = renderHistorySvg({
    history: state.history,
    rules: matchingRulesForChart,
    unitDivisor: state.unitDivisor,
  });

  const q = state.searchQuery.trim().toLowerCase();
  const tableCurrencies = currencies.filter((code) => {
    if (!q) return true;
    return (
      code.toLowerCase().includes(q) ||
      getCurrencyName(code).toLowerCase().includes(q)
    );
  });

  const compareRows = tableCurrencies
    .map((code) => {
      const boc = findQuote("boc", code);
      const cib = findQuote("cib", code);
      const cibG = findQuote("cib_global", code);
      if (!boc && !cib && !cibG) return "";

      const buys = [boc?.spotBuy, cib?.spotBuy, cibG?.spotBuy].filter(
        (v): v is number => typeof v === "number",
      );
      const sells = [boc?.spotSell, cib?.spotSell, cibG?.spotSell].filter(
        (v): v is number => typeof v === "number",
      );
      const maxBuy = buys.length ? Math.max(...buys) : null;
      const minSell = sells.length ? Math.min(...sells) : null;

      const cellVal = (
        quote: FxRateRecord | undefined,
        field: "spotBuy" | "spotSell",
        best: number | null,
      ) => {
        const val = quote?.[field] ?? null;
        const cls = val !== null && val === best ? "num best-cell" : "num";
        return `<span class="${cls}">${formatRate(val, state.unitDivisor)}</span>`;
      };

      return `
        <tr>
          <th scope="row">
            <button type="button" class="btn btn-sm" data-select-currency="${escapeHtml(code)}">
              ${escapeHtml(code)} · ${escapeHtml(getCurrencyName(code))}
            </button>
          </th>
          <td data-label="中行 汇买">${cellVal(boc, "spotBuy", maxBuy)}</td>
          <td data-label="中行 汇卖">${cellVal(boc, "spotSell", minSell)}</td>
          <td data-label="兴业 汇买">${cellVal(cib, "spotBuy", maxBuy)}</td>
          <td data-label="兴业 汇卖">${cellVal(cib, "spotSell", minSell)}</td>
          <td data-label="兴业寰宇 汇买">${cellVal(cibG, "spotBuy", maxBuy)}</td>
          <td data-label="兴业寰宇 汇卖">${cellVal(cibG, "spotSell", minSell)}</td>
        </tr>
      `;
    })
    .filter(Boolean)
    .join("");

  return `
    <section aria-label="数据源状态">
      <div class="source-grid">${sourceStrip}</div>
    </section>

    <section class="panel" aria-labelledby="focus-currency-title">
      <div class="panel-header">
        <div>
          <h2 id="focus-currency-title">${escapeHtml(selName)} (${escapeHtml(selCode)}) 三渠道实时牌价对比</h2>
          <p class="panel-subtitle">当前计价基准：${unitLabel}兑人民币（绿色标识为同币种最优结汇/购汇价）</p>
        </div>
        <div class="segmented" role="group" aria-label="计价单位切换">
          <button type="button" data-unit="1" aria-pressed="${state.unitDivisor === 1}">每 100 外币</button>
          <button type="button" data-unit="100" aria-pressed="${state.unitDivisor === 100}">每 1 外币</button>
        </div>
      </div>

      <div class="toolbar">
        <div class="chip-row" role="group" aria-label="常用币种快速切换">
          ${DEFAULT_CURRENCIES.map(
            (code) => `
              <button
                type="button"
                class="chip"
                data-select-currency="${code}"
                aria-pressed="${selCode === code}"
              >${code} ${escapeHtml(getCurrencyName(code))}</button>
            `,
          ).join("")}
        </div>
      </div>

      ${savingsHtml}
      <div class="quote-cards">${cardsHtml}</div>
    </section>

    <section class="panel" aria-labelledby="chart-title">
      <div class="panel-header">
        <div>
          <h2 id="chart-title">${escapeHtml(BANKS[state.chartBank].name)} · ${escapeHtml(selCode)} 历史走势</h2>
          <p class="panel-subtitle">虚线为当前已启用的监控规则目标阈值线</p>
        </div>
        <div class="chart-controls">
          <div class="segmented" role="group" aria-label="走势图银行切换">
            ${BANK_LIST.map(
              (b) => `
                <button type="button" data-chart-bank="${b.code}" aria-pressed="${state.chartBank === b.code}">
                  ${escapeHtml(b.shortName)}
                </button>
              `,
            ).join("")}
          </div>
          <div class="segmented" role="group" aria-label="走势图时间范围">
            ${(["24h", "7d", "30d", "90d"] as const)
              .map(
                (r) => `
                  <button type="button" data-chart-range="${r}" aria-pressed="${state.chartRange === r}">
                    ${r.toUpperCase()}
                  </button>
                `,
              )
              .join("")}
          </div>
        </div>
      </div>
      <div class="chart-container">${chartSvg}</div>
    </section>

    <section class="panel" aria-labelledby="compare-heading">
      <div class="panel-header">
        <div>
          <h2 id="compare-heading">全币种多行比价表</h2>
          <p class="panel-subtitle">点击币种可切换上方详情卡片与历史走势</p>
        </div>
        <search>
          <label for="currency-filter" class="visually-hidden">筛选币种</label>
          <input
            id="currency-filter"
            type="search"
            placeholder="搜索币种代码或名称（如 USD、日元）"
            value="${escapeHtml(state.searchQuery)}"
            autocorrect="off"
            autocapitalize="none"
            spellcheck="false"
            style="min-height:42px;padding:0.45rem 0.75rem;border:1px solid var(--border-strong);border-radius:var(--radius-sm);font:inherit;background:var(--bg-surface);color:var(--text-primary);min-width:240px;"
          />
        </search>
      </div>
      ${
        compareRows
          ? `
        <div tabindex="0" role="region" aria-labelledby="compare-table-caption" class="table-wrapper">
          <table class="data-table">
            <caption id="compare-table-caption">三渠道结售汇实时比价（${unitLabel}）</caption>
            <thead>
              <tr>
                <th scope="col">币种</th>
                <th scope="col">中行 汇买</th>
                <th scope="col">中行 汇卖</th>
                <th scope="col">兴业 汇买</th>
                <th scope="col">兴业 汇卖</th>
                <th scope="col">兴业寰宇 汇买</th>
                <th scope="col">兴业寰宇 汇卖</th>
              </tr>
            </thead>
            <tbody>${compareRows}</tbody>
          </table>
        </div>
      `
          : `<div class="empty-state">尚未采集到牌价数据，请点击右上角「立即抓取」获取最新数据。</div>`
      }
    </section>
  `;
}

function renderRulesPage(): string {
  const channelMap = new Map(state.channels.map((c) => [c.id, c]));

  const rowsHtml = state.rules
    .map((rule) => {
      const boundNames = rule.channelIds
        .map((id) => channelMap.get(id)?.name)
        .filter(Boolean)
        .join("、");

      const quietText =
        rule.quietStart && rule.quietEnd
          ? `${rule.quietStart}–${rule.quietEnd}`
          : "全天";

      return `
        <tr>
          <th scope="row">
            <div>${escapeHtml(rule.name)}</div>
            <div class="field-hint">${escapeHtml(BANKS[rule.bank].name)} · ${escapeHtml(rule.currency)}</div>
          </th>
          <td data-label="监控条件">
            <div>${escapeHtml(RATE_FIELD_LABELS[rule.rateField])}</div>
            <div class="num">${escapeHtml(OPERATOR_LABELS[rule.operator])} <strong>${rule.threshold}</strong></div>
          </td>
          <td data-label="防骚扰策略">
            <div>${rule.triggerMode === "edge" ? "边缘穿越触发" : `冷却 ${rule.cooldownMinutes} 分钟`}</div>
            <div class="field-hint">静默：${escapeHtml(quietText)}</div>
          </td>
          <td data-label="推送通道">
            ${boundNames ? escapeHtml(boundNames) : `<span class="badge badge-warn">未绑定通道</span>`}
          </td>
          <td data-label="状态 / 上次触发">
            <span class="badge ${rule.enabled ? "badge-ok" : "badge-neutral"}">
              ${rule.enabled ? "启用中" : "已暂停"}
            </span>
            <div class="field-hint num">${formatIsoLocal(rule.lastTriggeredAt)}</div>
          </td>
          <td data-label="操作">
            <div class="action-group">
              <button type="button" class="btn btn-sm" data-toggle-rule="${escapeHtml(rule.id)}">
                ${rule.enabled ? "暂停" : "启用"}
              </button>
              <button type="button" class="btn btn-sm" data-edit-rule="${escapeHtml(rule.id)}">编辑</button>
              <button type="button" class="btn btn-sm btn-danger" data-delete-rule="${escapeHtml(rule.id)}">删除</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");

  return `
    <section class="panel" aria-labelledby="rules-heading">
      <div class="panel-header">
        <div>
          <h2 id="rules-heading">结售汇价格监控规则</h2>
          <p class="panel-subtitle">所有规则阈值均按原始 100 外币牌价基准配置（如美元 668.00、日元 4.10），每 5 分钟由 Cron 自动评估。</p>
        </div>
        <button type="button" class="btn btn-primary" id="btn-new-rule">+ 新增监控规则</button>
      </div>
      ${
        state.rules.length
          ? `
        <div tabindex="0" role="region" aria-labelledby="rules-table-caption" class="table-wrapper">
          <table class="data-table">
            <caption id="rules-table-caption">已配置的监控规则列表</caption>
            <thead>
              <tr>
                <th scope="col">规则名称</th>
                <th scope="col">监控条件</th>
                <th scope="col">防骚扰策略</th>
                <th scope="col">推送通道</th>
                <th scope="col">状态 / 上次触发</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      `
          : `<div class="empty-state">暂无监控规则。点击「新增监控规则」设定购汇/结汇目标价预警。</div>`
      }
    </section>
  `;
}

function renderChannelsPage(): string {
  const rowsHtml = state.channels
    .map((ch) => {
      let summary = "";
      if (ch.type === "bark") {
        const cfg = ch.config as BarkChannelConfig;
        summary = `${cfg.serverUrl}（分组：${cfg.group || "FX-Monitor"}）`;
      } else {
        const cfg = ch.config as SmtpChannelConfig;
        summary = `${cfg.host}:${cfg.port} (${cfg.secureMode === "starttls" ? "STARTTLS" : "SMTPS TLS"}) → ${cfg.to.join(", ")}`;
      }

      const testBadge =
        ch.lastTestStatus === "ok"
          ? `<span class="badge badge-ok">测试通过</span>`
          : ch.lastTestStatus === "error"
            ? `<span class="badge badge-error">测试失败</span>`
            : `<span class="badge badge-neutral">未测试</span>`;

      const isTesting = state.testingChannelId === ch.id;

      return `
        <tr>
          <th scope="row">
            <div>${escapeHtml(ch.name)}</div>
            <span class="badge badge-accent">${ch.type === "bark" ? "Bark" : "SMTP"}</span>
          </th>
          <td data-label="配置摘要">
            <div class="num" style="word-break:break-all;">${escapeHtml(summary)}</div>
            <div class="field-hint">凭据状态：${escapeHtml(ch.secretHint)}</div>
          </td>
          <td data-label="启用 / 连通性">
            <div class="action-group">
              <span class="badge ${ch.enabled ? "badge-ok" : "badge-neutral"}">${ch.enabled ? "启用" : "停用"}</span>
              ${testBadge}
            </div>
            ${ch.lastTestError ? `<div class="field-error">${escapeHtml(ch.lastTestError)}</div>` : ""}
          </td>
          <td data-label="操作">
            <div class="action-group">
              <button type="button" class="btn btn-sm" data-test-channel="${escapeHtml(ch.id)}" ${isTesting ? "disabled" : ""}>
                ${isTesting ? "发送中..." : "测试推送"}
              </button>
              <button type="button" class="btn btn-sm" data-edit-channel="${escapeHtml(ch.id)}">编辑</button>
              <button type="button" class="btn btn-sm btn-danger" data-delete-channel="${escapeHtml(ch.id)}">删除</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");

  return `
    <section class="panel" aria-labelledby="channels-heading">
      <div class="panel-header">
        <div>
          <h2 id="channels-heading">推送通道配置（Bark / SMTP）</h2>
          <p class="panel-subtitle">所有 Bark Device Key 与 SMTP 密码均经 AES-256-GCM 加密存入 D1。SMTP 需使用 465 (TLS) 或 587 (STARTTLS)，Cloudflare Workers 禁用 25 端口。</p>
        </div>
        <button type="button" class="btn btn-primary" id="btn-new-channel">+ 新增推送通道</button>
      </div>
      ${
        state.channels.length
          ? `
        <div tabindex="0" role="region" aria-labelledby="channels-table-caption" class="table-wrapper">
          <table class="data-table">
            <caption id="channels-table-caption">已配置的通知推送通道</caption>
            <thead>
              <tr>
                <th scope="col">名称 / 类型</th>
                <th scope="col">目标配置</th>
                <th scope="col">状态 / 最近测试</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      `
          : `<div class="empty-state">尚未配置推送通道。支持官方/自建 Bark 推送及标准 SMTP 邮箱推送。</div>`
      }
    </section>
  `;
}

function renderLogsPage(): string {
  const rowsHtml = state.logs
    .map((log) => {
      const badge =
        log.status === "sent"
          ? `<span class="badge badge-ok">已发送</span>`
          : log.status === "skipped_quiet"
            ? `<span class="badge badge-warn">静默跳过</span>`
            : `<span class="badge badge-error">发送失败</span>`;

      return `
        <tr>
          <th scope="row" class="num">${formatIsoLocal(log.createdAt)}</th>
          <td data-label="规则">${escapeHtml(log.ruleName)}</td>
          <td data-label="银行 / 币种">${escapeHtml(BANKS[log.bank].shortName)} · ${escapeHtml(log.currency)}</td>
          <td data-label="口径 / 实际值 vs 阈值">
            <div>${escapeHtml(RATE_FIELD_LABELS[log.rateField])}</div>
            <div class="num"><strong>${log.actualValue}</strong> / 阈值 ${log.threshold}</div>
          </td>
          <td data-label="通道">${escapeHtml(log.channelName || "—")}</td>
          <td data-label="状态">
            ${badge}
            ${log.errorMessage ? `<div class="field-error">${escapeHtml(log.errorMessage)}</div>` : ""}
          </td>
        </tr>
      `;
    })
    .join("");

  return `
    <section class="panel" aria-labelledby="logs-heading">
      <div class="panel-header">
        <div>
          <h2 id="logs-heading">告警触发与投递日志</h2>
          <p class="panel-subtitle">展示最近 100 条规则触发与推送投递记录</p>
        </div>
      </div>
      ${
        state.logs.length
          ? `
        <div tabindex="0" role="region" aria-labelledby="logs-table-caption" class="table-wrapper">
          <table class="data-table">
            <caption id="logs-table-caption">告警历史记录</caption>
            <thead>
              <tr>
                <th scope="col">时间</th>
                <th scope="col">规则</th>
                <th scope="col">银行 / 币种</th>
                <th scope="col">口径 / 数值</th>
                <th scope="col">推送通道</th>
                <th scope="col">状态</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      `
          : `<div class="empty-state">暂无告警触发记录。</div>`
      }
    </section>
  `;
}

function renderApp(): void {
  const root = document.getElementById("app");
  if (!root) return;

  if (state.loading) {
    root.innerHTML = `<main class="auth-screen"><p>正在加载监控看板...</p></main>`;
    return;
  }

  if (!state.auth || !state.auth.authenticated) {
    root.innerHTML = renderAuthScreen();
    bindAuthEvents();
    return;
  }

  const identityLabel =
    state.auth.method === "cloudflare_access"
      ? `Cloudflare Access · ${state.auth.email || "已认证"}`
      : state.auth.method === "dev_bypass"
        ? "本地开发模式"
        : "管理员已登录";

  const content =
    state.page === "dashboard"
      ? renderDashboard()
      : state.page === "rules"
        ? renderRulesPage()
        : state.page === "channels"
          ? renderChannelsPage()
          : renderLogsPage();

  root.innerHTML = `
    <div class="shell">
      <header class="topbar">
        <div class="brand">
          <h1>银行结售汇价格监控</h1>
          <p class="brand-sub">中国银行 · 兴业银行 · 兴业寰宇人生卡（5 折点差）</p>
        </div>
        <div class="topbar-actions">
          <span class="user-pill">${escapeHtml(identityLabel)}</span>
          <button type="button" class="btn btn-primary" id="btn-refresh" ${state.refreshing ? "disabled" : ""}>
            ${state.refreshing ? "抓取中..." : "立即抓取"}
          </button>
          ${
            state.auth.method === "password_session"
              ? `<button type="button" class="btn" id="btn-logout">退出</button>`
              : ""
          }
        </div>
      </header>

      <nav class="nav-bar" aria-label="主导航">
        <button type="button" class="nav-btn" data-nav="dashboard" ${state.page === "dashboard" ? 'aria-current="page"' : ""}>实时看板</button>
        <button type="button" class="nav-btn" data-nav="rules" ${state.page === "rules" ? 'aria-current="page"' : ""}>监控规则 (${state.rules.length})</button>
        <button type="button" class="nav-btn" data-nav="channels" ${state.page === "channels" ? 'aria-current="page"' : ""}>推送通道 (${state.channels.length})</button>
        <button type="button" class="nav-btn" data-nav="logs" ${state.page === "logs" ? 'aria-current="page"' : ""}>告警日志</button>
      </nav>

      <main>${content}</main>
    </div>

    <dialog id="rule-dialog" closedby="any" aria-labelledby="rule-dialog-title">
      <div class="dialog-inner" id="rule-dialog-body"></div>
    </dialog>

    <dialog id="channel-dialog" closedby="any" aria-labelledby="channel-dialog-title">
      <div class="dialog-inner" id="channel-dialog-body"></div>
    </dialog>

    <dialog id="confirm-dialog" aria-labelledby="confirm-dialog-title">
      <div class="dialog-inner" id="confirm-dialog-body"></div>
    </dialog>
  `;

  bindAppEvents();
}

function bindAuthEvents(): void {
  const reloadBtn = document.getElementById("btn-reload-access");
  reloadBtn?.addEventListener("click", () => window.location.reload());

  const pwdInput = document.getElementById("admin-password") as HTMLInputElement | null;
  const toggleBtn = document.getElementById("toggle-login-pwd") as HTMLButtonElement | null;
  toggleBtn?.addEventListener("click", () => {
    if (!pwdInput) return;
    const showing = pwdInput.type === "text";
    pwdInput.type = showing ? "password" : "text";
    toggleBtn.setAttribute("aria-pressed", String(!showing));
    toggleBtn.textContent = showing ? "显示" : "隐藏";
  });

  const form = document.getElementById("login-form") as HTMLFormElement | null;
  const errEl = document.getElementById("login-error");
  const submitBtn = document.getElementById("login-submit") as HTMLButtonElement | null;

  pwdInput?.addEventListener("input", () => {
    if (errEl) errEl.textContent = "";
  });

  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!pwdInput?.value) {
      if (errEl) errEl.textContent = "请输入管理密码";
      pwdInput?.focus();
      return;
    }
    if (submitBtn) submitBtn.disabled = true;
    try {
      await api.login(pwdInput.value);
      state.auth = await api.getAuthMe();
      await loadAllData();
      renderApp();
      showToast("登录成功", "ok");
    } catch (err) {
      if (errEl) {
        errEl.textContent = err instanceof Error ? err.message : "登录失败";
      }
      pwdInput.focus();
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

function openConfirmDialog(title: string, message: string, onConfirm: () => Promise<void>): void {
  const dialog = document.getElementById("confirm-dialog") as HTMLDialogElement | null;
  const body = document.getElementById("confirm-dialog-body");
  if (!dialog || !body) return;

  body.innerHTML = `
    <div class="dialog-header">
      <h1 id="confirm-dialog-title">${escapeHtml(title)}</h1>
    </div>
    <p>${escapeHtml(message)}</p>
    <form method="dialog" class="dialog-actions">
      <button type="submit" value="cancel" class="btn" autofocus>取消</button>
      <button type="submit" value="confirm" class="btn btn-danger">确认删除</button>
    </form>
  `;

  dialog.onclose = async () => {
    const val = dialog.returnValue;
    dialog.returnValue = "";
    if (val === "confirm") {
      await onConfirm();
    }
  };
  dialog.showModal();
}

function openRuleDialog(existing?: MonitorRule): void {
  const dialog = document.getElementById("rule-dialog") as HTMLDialogElement | null;
  const body = document.getElementById("rule-dialog-body");
  if (!dialog || !body) return;

  const currencies = getAvailableCurrencies();
  const initialBank: BankCode = existing?.bank ?? state.chartBank;
  const initialCurrency = existing?.currency ?? state.selectedCurrency;
  const initialField: RateField = existing?.rateField ?? "spot_sell";
  const initialOp: RuleOperator = existing?.operator ?? "lte";
  const initialMode: TriggerMode = existing?.triggerMode ?? "cooldown";
  const selectedChannelIds = new Set(existing?.channelIds ?? state.channels.filter((c) => c.enabled).map((c) => c.id));

  body.innerHTML = `
    <div class="dialog-header">
      <h1 id="rule-dialog-title">${existing ? "编辑监控规则" : "新增监控规则"}</h1>
      <button type="button" class="btn btn-sm" id="rule-close-x" aria-label="关闭弹窗">关闭</button>
    </div>
    <form id="rule-form" class="form-stack" method="post" novalidate>
      <div class="field">
        <label for="rule-name">规则名称 <span aria-hidden="true">*</span></label>
        <input id="rule-name" name="name" type="text" required maxlength="80" autofocus value="${escapeHtml(existing?.name ?? "")}" placeholder="例如：兴业寰宇 USD 购汇低于 668" />
      </div>

      <div class="form-grid">
        <div class="field">
          <label for="rule-bank">银行渠道</label>
          <select id="rule-bank" name="bank">
            ${BANK_LIST.map((b) => `<option value="${b.code}" ${b.code === initialBank ? "selected" : ""}>${escapeHtml(b.name)}</option>`).join("")}
          </select>
        </div>
        <div class="field">
          <label for="rule-currency">币种</label>
          <select id="rule-currency" name="currency">
            ${currencies.map((c) => `<option value="${c}" ${c === initialCurrency ? "selected" : ""}>${c} · ${escapeHtml(getCurrencyName(c))}</option>`).join("")}
          </select>
        </div>
      </div>

      <div id="rule-live-ref" class="field-hint num"></div>

      <div class="form-grid">
        <div class="field">
          <label for="rule-field">牌价口径</label>
          <select id="rule-field" name="rateField">
            ${(Object.keys(RATE_FIELD_LABELS) as RateField[])
              .map((f) => `<option value="${f}" ${f === initialField ? "selected" : ""}>${escapeHtml(RATE_FIELD_LABELS[f])}</option>`)
              .join("")}
          </select>
        </div>
        <div class="field">
          <label for="rule-operator">触发条件</label>
          <select id="rule-operator" name="operator">
            ${(Object.keys(OPERATOR_LABELS) as RuleOperator[])
              .map((op) => `<option value="${op}" ${op === initialOp ? "selected" : ""}>${escapeHtml(OPERATOR_LABELS[op])}</option>`)
              .join("")}
          </select>
        </div>
      </div>

      <div class="form-grid">
        <div class="field">
          <label for="rule-threshold">目标阈值（按 100 外币或百分比）<span aria-hidden="true">*</span></label>
          <input id="rule-threshold" name="threshold" type="text" inputmode="decimal" required value="${existing ? String(existing.threshold) : ""}" placeholder="例如 668.50 或 0.5" />
        </div>
        <div class="field">
          <label for="rule-cooldown">冷却时间（分钟）</label>
          <input id="rule-cooldown" name="cooldownMinutes" type="text" inputmode="numeric" required value="${String(existing?.cooldownMinutes ?? 60)}" />
        </div>
      </div>

      <fieldset class="group-box">
        <legend>触发模式</legend>
        <div class="choice-row">
          <label class="choice-item">
            <input type="radio" name="triggerMode" value="cooldown" ${initialMode === "cooldown" ? "checked" : ""} />
            <span>冷却重复提醒（冷却期满仍满足则再次推送）</span>
          </label>
          <label class="choice-item">
            <input type="radio" name="triggerMode" value="edge" ${initialMode === "edge" ? "checked" : ""} />
            <span>边缘穿越触发（仅穿越阈值瞬间提醒一次）</span>
          </label>
        </div>
      </fieldset>

      <fieldset class="group-box">
        <legend>静默时段（可选，北京时间 Asia/Shanghai）</legend>
        <div class="form-grid">
          <div class="field">
            <label for="rule-quiet-start">开始时间</label>
            <input id="rule-quiet-start" name="quietStart" type="time" value="${escapeHtml(existing?.quietStart ?? "")}" />
          </div>
          <div class="field">
            <label for="rule-quiet-end">结束时间</label>
            <input id="rule-quiet-end" name="quietEnd" type="time" value="${escapeHtml(existing?.quietEnd ?? "")}" />
          </div>
        </div>
      </fieldset>

      <fieldset class="group-box">
        <legend>绑定推送通道（可多选）</legend>
        ${
          state.channels.length
            ? `<div class="choice-row">
                ${state.channels
                  .map(
                    (ch) => `
                  <label class="choice-item">
                    <input type="checkbox" name="channelIds" value="${escapeHtml(ch.id)}" ${selectedChannelIds.has(ch.id) ? "checked" : ""} />
                    <span>${escapeHtml(ch.name)} (${ch.type.toUpperCase()})</span>
                  </label>
                `,
                  )
                  .join("")}
              </div>`
            : `<p class="field-hint">尚未配置推送通道，请先前往「推送通道」添加 Bark 或 SMTP。</p>`
        }
      </fieldset>

      <label class="choice-item">
        <input type="checkbox" name="enabled" ${existing ? (existing.enabled ? "checked" : "") : "checked"} />
        <span>立即启用此规则</span>
      </label>

      <div id="rule-form-error" class="field-error" role="alert"></div>

      <div class="dialog-actions">
        <button type="button" class="btn" id="rule-cancel">取消</button>
        <button type="submit" class="btn btn-primary" id="rule-save">保存规则</button>
      </div>
    </form>
  `;

  attachLightDismissFallback(dialog);
  dialog.querySelector("#rule-close-x")?.addEventListener("click", () => dialog.close());
  dialog.querySelector("#rule-cancel")?.addEventListener("click", () => dialog.close());

  const bankSelect = dialog.querySelector("#rule-bank") as HTMLSelectElement;
  const currencySelect = dialog.querySelector("#rule-currency") as HTMLSelectElement;
  const refEl = dialog.querySelector("#rule-live-ref")!;

  const updateRefHint = () => {
    const q = findQuote(bankSelect.value as BankCode, currencySelect.value);
    refEl.textContent = q
      ? `当前参考（每100外币）：现汇买入 ${q.spotBuy ?? "—"} | 现汇卖出 ${q.spotSell ?? "—"} | 中间价 ${q.middleRate ?? "—"}`
      : "当前暂无该银行该币种的历史快照";
  };
  updateRefHint();
  bankSelect.addEventListener("change", updateRefHint);
  currencySelect.addEventListener("change", updateRefHint);

  const form = dialog.querySelector("#rule-form") as HTMLFormElement;
  const errEl = dialog.querySelector("#rule-form-error")!;
  const saveBtn = dialog.querySelector("#rule-save") as HTMLButtonElement;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    errEl.textContent = "";
    const fd = new FormData(form);
    const channelIds = fd.getAll("channelIds").map(String);
    const payload = {
      name: String(fd.get("name") ?? "").trim(),
      bank: String(fd.get("bank")),
      currency: String(fd.get("currency")),
      rateField: String(fd.get("rateField")),
      operator: String(fd.get("operator")),
      threshold: Number(fd.get("threshold")),
      triggerMode: String(fd.get("triggerMode") ?? "cooldown"),
      cooldownMinutes: Number(fd.get("cooldownMinutes") ?? 60),
      quietStart: String(fd.get("quietStart") ?? "").trim() || null,
      quietEnd: String(fd.get("quietEnd") ?? "").trim() || null,
      timezone: "Asia/Shanghai",
      channelIds,
      enabled: fd.get("enabled") === "on",
    };

    saveBtn.disabled = true;
    try {
      if (existing) {
        await api.updateRule(existing.id, payload);
        showToast("监控规则已更新", "ok");
      } else {
        await api.createRule(payload);
        showToast("监控规则已创建", "ok");
      }
      dialog.close();
      await loadAllData();
      renderApp();
    } catch (err) {
      errEl.textContent = err instanceof Error ? err.message : "保存失败";
    } finally {
      saveBtn.disabled = false;
    }
  });

  dialog.showModal();
}

function openChannelDialog(existing?: NotificationChannelView): void {
  const dialog = document.getElementById("channel-dialog") as HTMLDialogElement | null;
  const body = document.getElementById("channel-dialog-body");
  if (!dialog || !body) return;

  let currentType: ChannelType = existing?.type ?? "bark";
  const barkCfg =
    existing?.type === "bark"
      ? (existing.config as BarkChannelConfig)
      : { serverUrl: "https://api.day.app", group: "FX-Monitor", level: "active" as const };
  const smtpCfg =
    existing?.type === "smtp"
      ? (existing.config as SmtpChannelConfig)
      : {
          host: "",
          port: 465,
          secureMode: "implicit_tls" as const,
          username: "",
          from: "",
          to: [],
        };

  body.innerHTML = `
    <div class="dialog-header">
      <h1 id="channel-dialog-title">${existing ? "编辑推送通道" : "新增推送通道"}</h1>
      <button type="button" class="btn btn-sm" id="ch-close-x" aria-label="关闭弹窗">关闭</button>
    </div>
    <form id="channel-form" class="form-stack" method="post" novalidate>
      <div class="field">
        <label for="ch-name">通道名称 <span aria-hidden="true">*</span></label>
        <input id="ch-name" name="name" type="text" required maxlength="60" autofocus value="${escapeHtml(existing?.name ?? "")}" placeholder="例如：iPhone Bark 或 QQ 邮箱提醒" />
      </div>

      <fieldset class="group-box">
        <legend>通道类型</legend>
        <div class="choice-row">
          <label class="choice-item">
            <input type="radio" name="type" value="bark" ${currentType === "bark" ? "checked" : ""} ${existing ? "disabled" : ""} />
            <span>Bark 推送（官方 / 自建）</span>
          </label>
          <label class="choice-item">
            <input type="radio" name="type" value="smtp" ${currentType === "smtp" ? "checked" : ""} ${existing ? "disabled" : ""} />
            <span>SMTP 邮件推送（465 TLS / 587 STARTTLS）</span>
          </label>
        </div>
      </fieldset>

      <div id="bark-fields" class="form-stack" ${currentType === "bark" ? "" : "hidden"}>
        <div class="field">
          <label for="bark-url">Bark Server URL <span aria-hidden="true">*</span></label>
          <input id="bark-url" name="barkServerUrl" type="url" autocorrect="off" autocapitalize="none" spellcheck="false" value="${escapeHtml(barkCfg.serverUrl)}" placeholder="https://api.day.app" />
        </div>
        <div class="field">
          <label for="bark-key">Device Key ${existing ? "（留空保持原有密钥）" : '<span aria-hidden="true">*</span>'}</label>
          <div class="password-wrap">
            <input id="bark-key" name="barkSecret" type="password" autocomplete="new-password" autocorrect="off" autocapitalize="none" spellcheck="false" placeholder="${existing ? "已加密存储，留空则不修改" : "填入 Bark App 中的 Device Key"}" />
            <button type="button" class="btn" data-toggle-pwd="bark-key" aria-pressed="false">显示</button>
          </div>
        </div>
        <div class="form-grid">
          <div class="field">
            <label for="bark-group">消息分组 (Group)</label>
            <input id="bark-group" name="barkGroup" type="text" value="${escapeHtml(barkCfg.group ?? "FX-Monitor")}" />
          </div>
          <div class="field">
            <label for="bark-level">提醒级别</label>
            <select id="bark-level" name="barkLevel">
              <option value="active" ${barkCfg.level === "active" ? "selected" : ""}>默认 (active)</option>
              <option value="timeSensitive" ${barkCfg.level === "timeSensitive" ? "selected" : ""}>时效性通知 (timeSensitive)</option>
              <option value="passive" ${barkCfg.level === "passive" ? "selected" : ""}>静默通知 (passive)</option>
            </select>
          </div>
        </div>
        <div class="field">
          <label for="bark-sound">提示音（可选）</label>
          <input id="bark-sound" name="barkSound" type="text" value="${escapeHtml(barkCfg.sound ?? "")}" placeholder="例如 minuet、bell（留空用默认）" />
        </div>
      </div>

      <div id="smtp-fields" class="form-stack" ${currentType === "smtp" ? "" : "hidden"}>
        <div>
          <div class="field-hint" style="margin-bottom:0.4rem;">常用邮箱一键填入：</div>
          <div class="preset-row">
            <button type="button" class="btn btn-sm" data-smtp-preset="qq">QQ 邮箱 (465)</button>
            <button type="button" class="btn btn-sm" data-smtp-preset="163">163 邮箱 (465)</button>
            <button type="button" class="btn btn-sm" data-smtp-preset="gmail">Gmail (587 STARTTLS)</button>
            <button type="button" class="btn btn-sm" data-smtp-preset="outlook">Outlook (587 STARTTLS)</button>
          </div>
        </div>

        <div class="form-grid">
          <div class="field">
            <label for="smtp-host">SMTP 服务器 <span aria-hidden="true">*</span></label>
            <input id="smtp-host" name="smtpHost" type="text" autocorrect="off" autocapitalize="none" spellcheck="false" value="${escapeHtml(smtpCfg.host)}" placeholder="smtp.qq.com" />
          </div>
          <div class="field">
            <label for="smtp-port">端口（禁止 25）<span aria-hidden="true">*</span></label>
            <input id="smtp-port" name="smtpPort" type="text" inputmode="numeric" value="${String(smtpCfg.port)}" />
            <span class="field-hint">支持 465 (TLS) 或 587 (STARTTLS)</span>
          </div>
        </div>

        <fieldset class="group-box">
          <legend>加密方式</legend>
          <div class="choice-row">
            <label class="choice-item">
              <input type="radio" name="smtpSecureMode" value="implicit_tls" ${smtpCfg.secureMode === "implicit_tls" ? "checked" : ""} />
              <span>隐式 TLS / SMTPS（常用端口 465）</span>
            </label>
            <label class="choice-item">
              <input type="radio" name="smtpSecureMode" value="starttls" ${smtpCfg.secureMode === "starttls" ? "checked" : ""} />
              <span>STARTTLS 升级加密（常用端口 587）</span>
            </label>
          </div>
        </fieldset>

        <div class="form-grid">
          <div class="field">
            <label for="smtp-user">SMTP 用户名 <span aria-hidden="true">*</span></label>
            <input id="smtp-user" name="smtpUsername" type="text" autocomplete="username" autocorrect="off" autocapitalize="none" spellcheck="false" value="${escapeHtml(smtpCfg.username)}" placeholder="your@qq.com" />
          </div>
          <div class="field">
            <label for="smtp-pass">密码 / 授权码 ${existing ? "（留空保持原值）" : '<span aria-hidden="true">*</span>'}</label>
            <div class="password-wrap">
              <input id="smtp-pass" name="smtpSecret" type="password" autocomplete="new-password" placeholder="${existing ? "已加密存储，留空则不修改" : "邮箱授权码 / App Password"}" />
              <button type="button" class="btn" data-toggle-pwd="smtp-pass" aria-pressed="false">显示</button>
            </div>
          </div>
        </div>

        <div class="form-grid">
          <div class="field">
            <label for="smtp-from">发件人邮箱 (From) <span aria-hidden="true">*</span></label>
            <input id="smtp-from" name="smtpFrom" type="email" autocorrect="off" autocapitalize="none" spellcheck="false" value="${escapeHtml(smtpCfg.from)}" placeholder="your@qq.com" />
          </div>
          <div class="field">
            <label for="smtp-to">收件人邮箱（逗号分隔）<span aria-hidden="true">*</span></label>
            <input id="smtp-to" name="smtpTo" type="text" autocorrect="off" autocapitalize="none" spellcheck="false" value="${escapeHtml(smtpCfg.to.join(", "))}" placeholder="receiver@example.com" />
          </div>
        </div>
      </div>

      <label class="choice-item">
        <input type="checkbox" name="enabled" ${existing ? (existing.enabled ? "checked" : "") : "checked"} />
        <span>启用此推送通道</span>
      </label>

      <div id="channel-form-error" class="field-error" role="alert"></div>

      <div class="dialog-actions">
        <button type="button" class="btn" id="ch-cancel">取消</button>
        <button type="submit" class="btn btn-primary" id="ch-save">保存通道</button>
      </div>
    </form>
  `;

  attachLightDismissFallback(dialog);
  dialog.querySelector("#ch-close-x")?.addEventListener("click", () => dialog.close());
  dialog.querySelector("#ch-cancel")?.addEventListener("click", () => dialog.close());

  const barkBox = dialog.querySelector("#bark-fields") as HTMLElement;
  const smtpBox = dialog.querySelector("#smtp-fields") as HTMLElement;

  dialog.querySelectorAll<HTMLInputElement>('input[name="type"]').forEach((radio) => {
    radio.addEventListener("change", () => {
      currentType = radio.value as ChannelType;
      barkBox.hidden = currentType !== "bark";
      smtpBox.hidden = currentType !== "smtp";
    });
  });

  dialog.querySelectorAll<HTMLButtonElement>("[data-toggle-pwd]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetId = btn.dataset.togglePwd!;
      const inp = dialog.querySelector(`#${targetId}`) as HTMLInputElement | null;
      if (!inp) return;
      const showing = inp.type === "text";
      inp.type = showing ? "password" : "text";
      btn.setAttribute("aria-pressed", String(!showing));
      btn.textContent = showing ? "显示" : "隐藏";
    });
  });

  const presets: Record<string, { host: string; port: string; mode: "implicit_tls" | "starttls" }> = {
    qq: { host: "smtp.qq.com", port: "465", mode: "implicit_tls" },
    "163": { host: "smtp.163.com", port: "465", mode: "implicit_tls" },
    gmail: { host: "smtp.gmail.com", port: "587", mode: "starttls" },
    outlook: { host: "smtp-mail.outlook.com", port: "587", mode: "starttls" },
  };
  dialog.querySelectorAll<HTMLButtonElement>("[data-smtp-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = presets[btn.dataset.smtpPreset!];
      if (!p) return;
      (dialog.querySelector("#smtp-host") as HTMLInputElement).value = p.host;
      (dialog.querySelector("#smtp-port") as HTMLInputElement).value = p.port;
      const modeRadio = dialog.querySelector(
        `input[name="smtpSecureMode"][value="${p.mode}"]`,
      ) as HTMLInputElement | null;
      if (modeRadio) modeRadio.checked = true;
    });
  });

  const portInput = dialog.querySelector("#smtp-port") as HTMLInputElement;
  const errEl = dialog.querySelector("#channel-form-error")!;
  portInput.addEventListener("blur", () => {
    if (Number(portInput.value) === 25) {
      portInput.setCustomValidity("Cloudflare Workers 禁用 25 端口，请使用 465 或 587");
      errEl.textContent = "Cloudflare Workers 禁用 25 端口，请改用 465 (TLS) 或 587 (STARTTLS)";
    } else {
      portInput.setCustomValidity("");
    }
  });
  portInput.addEventListener("input", () => {
    portInput.setCustomValidity("");
    errEl.textContent = "";
  });

  const form = dialog.querySelector("#channel-form") as HTMLFormElement;
  const saveBtn = dialog.querySelector("#ch-save") as HTMLButtonElement;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    errEl.textContent = "";
    const fd = new FormData(form);
    const name = String(fd.get("name") ?? "").trim();
    const enabled = fd.get("enabled") === "on";

    let config: Record<string, unknown>;
    let secret: string;

    if (currentType === "bark") {
      config = {
        serverUrl: String(fd.get("barkServerUrl") ?? "").trim(),
        group: String(fd.get("barkGroup") ?? "FX-Monitor").trim(),
        level: String(fd.get("barkLevel") ?? "active"),
        sound: String(fd.get("barkSound") ?? "").trim() || undefined,
      };
      secret = String(fd.get("barkSecret") ?? "").trim();
    } else {
      const port = Number(fd.get("smtpPort"));
      if (port === 25) {
        errEl.textContent = "Cloudflare Workers 禁用 25 端口，请改用 465 (TLS) 或 587 (STARTTLS)";
        portInput.focus();
        return;
      }
      config = {
        host: String(fd.get("smtpHost") ?? "").trim(),
        port,
        secureMode: String(fd.get("smtpSecureMode") ?? "implicit_tls"),
        username: String(fd.get("smtpUsername") ?? "").trim(),
        from: String(fd.get("smtpFrom") ?? "").trim(),
        to: String(fd.get("smtpTo") ?? "")
          .split(/[,;\n]/)
          .map((s) => s.trim())
          .filter(Boolean),
      };
      secret = String(fd.get("smtpSecret") ?? "").trim();
    }

    saveBtn.disabled = true;
    try {
      if (existing) {
        await api.updateChannel(existing.id, {
          name,
          config,
          secret: secret || undefined,
          enabled,
        });
        showToast("推送通道已更新", "ok");
      } else {
        await api.createChannel({
          name,
          type: currentType,
          config,
          secret,
          enabled,
        });
        showToast("推送通道已创建", "ok");
      }
      dialog.close();
      await loadAllData();
      renderApp();
    } catch (err) {
      errEl.textContent = err instanceof Error ? err.message : "保存失败";
    } finally {
      saveBtn.disabled = false;
    }
  });

  dialog.showModal();
}

function bindAppEvents(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-nav]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.page = btn.dataset.nav as PageKey;
      renderApp();
    });
  });

  document.getElementById("btn-refresh")?.addEventListener("click", async () => {
    state.refreshing = true;
    renderApp();
    try {
      const res = await api.refreshRates();
      await loadAllData();
      const failed = res.sources.filter((s) => !s.ok);
      if (failed.length > 0) {
        showToast(
          `刷新完成（新增 ${res.insertedRates} 条，部分源失败：${failed.map((f) => f.bank).join(", ")}）`,
          "error",
        );
      } else {
        showToast(
          `抓取成功：新增 ${res.insertedRates} 条变化记录，发送 ${res.alertsSent} 条提醒`,
          "ok",
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "刷新失败", "error");
    } finally {
      state.refreshing = false;
      renderApp();
    }
  });

  document.getElementById("btn-logout")?.addEventListener("click", async () => {
    await api.logout();
    state.auth = await api.getAuthMe();
    renderApp();
    showToast("已退出登录");
  });

  document.querySelectorAll<HTMLButtonElement>("[data-unit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.unitDivisor = btn.dataset.unit === "100" ? 100 : 1;
      renderApp();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-select-currency]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      state.selectedCurrency = btn.dataset.selectCurrency!;
      await loadHistory();
      renderApp();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-chart-bank]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      state.chartBank = btn.dataset.chartBank as BankCode;
      await loadHistory();
      renderApp();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-chart-range]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      state.chartRange = btn.dataset.chartRange as AppState["chartRange"];
      await loadHistory();
      renderApp();
    });
  });

  const searchInput = document.getElementById("currency-filter") as HTMLInputElement | null;
  searchInput?.addEventListener("input", () => {
    const pos = searchInput.selectionStart;
    state.searchQuery = searchInput.value;
    renderApp();
    const nextInput = document.getElementById("currency-filter") as HTMLInputElement | null;
    if (nextInput) {
      nextInput.focus();
      if (pos !== null) nextInput.setSelectionRange(pos, pos);
    }
  });

  document.getElementById("btn-new-rule")?.addEventListener("click", () => openRuleDialog());
  document.querySelectorAll<HTMLButtonElement>("[data-edit-rule]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const rule = state.rules.find((r) => r.id === btn.dataset.editRule);
      if (rule) openRuleDialog(rule);
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-toggle-rule]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const rule = state.rules.find((r) => r.id === btn.dataset.toggleRule);
      if (!rule) return;
      try {
        await api.updateRule(rule.id, { ...rule, enabled: !rule.enabled });
        await loadAllData();
        renderApp();
        showToast(rule.enabled ? "规则已暂停" : "规则已启用", "ok");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "更新失败", "error");
      }
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-delete-rule]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const rule = state.rules.find((r) => r.id === btn.dataset.deleteRule);
      if (!rule) return;
      openConfirmDialog("删除监控规则", `确定要删除规则「${rule.name}」吗？此操作不可撤销。`, async () => {
        try {
          await api.deleteRule(rule.id);
          await loadAllData();
          renderApp();
          showToast("规则已删除", "ok");
        } catch (err) {
          showToast(err instanceof Error ? err.message : "删除失败", "error");
        }
      });
    });
  });

  document.getElementById("btn-new-channel")?.addEventListener("click", () => openChannelDialog());
  document.querySelectorAll<HTMLButtonElement>("[data-edit-channel]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const ch = state.channels.find((c) => c.id === btn.dataset.editChannel);
      if (ch) openChannelDialog(ch);
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-delete-channel]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const ch = state.channels.find((c) => c.id === btn.dataset.deleteChannel);
      if (!ch) return;
      openConfirmDialog("删除推送通道", `确定要删除推送通道「${ch.name}」吗？`, async () => {
        try {
          await api.deleteChannel(ch.id);
          await loadAllData();
          renderApp();
          showToast("推送通道已删除", "ok");
        } catch (err) {
          showToast(err instanceof Error ? err.message : "删除失败", "error");
        }
      });
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-test-channel]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.testChannel!;
      state.testingChannelId = id;
      renderApp();
      try {
        await api.testChannel(id);
        showToast("测试推送发送成功，请检查 Bark / 邮箱收件箱", "ok");
      } catch (err) {
        showToast(
          `测试推送失败：${err instanceof Error ? err.message : String(err)}`,
          "error",
        );
      } finally {
        state.testingChannelId = null;
        await loadAllData();
        renderApp();
      }
    });
  });
}

async function bootstrap(): Promise<void> {
  renderApp();
  try {
    state.auth = await api.getAuthMe();
    if (state.auth.authenticated) {
      await loadAllData();
    }
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      state.auth = {
        authenticated: false,
        method: "none",
        email: null,
        accessEnabled: false,
        passwordEnabled: true,
        authConfigured: true,
      };
    } else {
      showToast(err instanceof Error ? err.message : "初始化失败", "error");
    }
  } finally {
    state.loading = false;
    renderApp();
  }
}

void bootstrap();
