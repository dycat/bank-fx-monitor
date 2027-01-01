import type {
  BarkChannelConfig,
  FxRateQuote,
  NotifyHubChannelConfig,
  SmtpChannelConfig,
} from "../../shared/types";
import { fetchAllBankRates } from "../adapters";
import {
  get30DayStats,
  getBaselineRate24h,
  insertAlertLog,
  listChannels,
  listEnabledRules,
  saveRatesWithChangeDetection,
  updateRuleEvaluationState,
  upsertSourceStatus,
  type ChannelRow,
} from "../db/repository";
import type { WorkerEnv } from "../env";
import { decryptSecret } from "../lib/crypto";
import { sendBarkNotification } from "../notifiers/bark";
import { sendNotifyHubNotification } from "../notifiers/notifyHub";
import { sendSmtpNotification } from "../notifiers/smtp";
import type { AlertMessagePayload } from "../notifiers/types";
import { buildAlertMessage, evaluateRuleDecision } from "./evaluator";

export interface SyncRunSummary {
  fetchedAt: string;
  sources: Array<{
    bank: string;
    ok: boolean;
    rowCount: number;
    latencyMs: number;
    error: string | null;
  }>;
  insertedRates: number;
  skippedUnchanged: number;
  rejectedAnomalies: number;
  evaluatedRules: number;
  alertsSent: number;
  alertsFailed: number;
  alertsSkippedQuiet: number;
}

export async function dispatchToChannel(
  channel: ChannelRow,
  payload: AlertMessagePayload,
  encryptionKey: string,
  notifyHubService?: Fetcher,
): Promise<void> {
  const secret = await decryptSecret(
    channel.secret_ciphertext,
    channel.secret_iv,
    encryptionKey,
  );
  if (channel.type === "bark") {
    const cfg = JSON.parse(channel.config_json) as BarkChannelConfig;
    await sendBarkNotification(cfg, secret, payload);
  } else if (channel.type === "smtp") {
    const cfg = JSON.parse(channel.config_json) as SmtpChannelConfig;
    await sendSmtpNotification(cfg, secret, payload);
  } else if (channel.type === "notify_hub") {
    const cfg = JSON.parse(channel.config_json) as NotifyHubChannelConfig;
    await sendNotifyHubNotification(cfg, secret, payload, {
      serviceBinding: notifyHubService,
    });
  } else {
    throw new Error(`Unsupported notification channel type: ${String(channel.type)}`);
  }
}

export async function runSyncAndEvaluate(
  env: WorkerEnv,
  options: { dashboardOrigin?: string } = {},
): Promise<SyncRunSummary> {
  const now = new Date();
  const attemptAt = now.toISOString();
  const fetchResults = await fetchAllBankRates();

  const allQuotes: FxRateQuote[] = [];
  for (const result of fetchResults) {
    await upsertSourceStatus(env.DB, {
      bank: result.bank,
      ok: result.ok,
      attemptAt,
      publishedAt: result.publishedAt,
      latencyMs: result.latencyMs,
      rowCount: result.quotes.length,
      error: result.error,
    });
    if (result.ok) {
      allQuotes.push(...result.quotes);
    }
  }

  const saveStats = await saveRatesWithChangeDetection(env.DB, allQuotes);
  const quoteMap = new Map<string, FxRateQuote>();
  for (const quote of saveStats.acceptedQuotes) {
    quoteMap.set(`${quote.bank}:${quote.currency}`, quote);
  }

  const [rules, channels, stats30d] = await Promise.all([
    listEnabledRules(env.DB),
    listChannels(env.DB),
    get30DayStats(env.DB, now),
  ]);
  const channelMap = new Map(channels.map((ch) => [ch.id, ch]));
  const stats30dMap = new Map(
    stats30d.map((s) => [`${s.bank}:${s.currency}`, s]),
  );

  let alertsSent = 0;
  let alertsFailed = 0;
  let alertsSkippedQuiet = 0;

  for (const rule of rules) {
    const quote = quoteMap.get(`${rule.bank}:${rule.currency}`);
    if (!quote) continue;

    let baselineValue: number | null = null;
    if (rule.operator === "pct_up" || rule.operator === "pct_down") {
      baselineValue = await getBaselineRate24h(
        env.DB,
        rule.bank,
        rule.currency,
        rule.rateField,
        now,
      );
    }

    let min30dValue: number | null = null;
    let sampleCount30d = 0;
    if (rule.operator === "low_30d") {
      const s = stats30dMap.get(`${rule.bank}:${rule.currency}`);
      if (s) {
        if (rule.rateField === "spot_sell") {
          min30dValue = s.minSpotSell;
          sampleCount30d = s.spotSellCount;
        } else if (rule.rateField === "spot_buy") {
          min30dValue = s.minSpotBuy;
          sampleCount30d = s.spotBuyCount;
        } else if (rule.rateField === "cash_sell") {
          min30dValue = s.minCashSell;
          sampleCount30d = s.cashSellCount;
        } else if (rule.rateField === "cash_buy") {
          min30dValue = s.minCashBuy;
          sampleCount30d = s.cashBuyCount;
        } else {
          min30dValue = s.minMiddleRate;
          sampleCount30d = s.middleRateCount;
        }
      }
    }

    const decision = evaluateRuleDecision({
      rule,
      quote,
      baselineValue,
      min30dValue,
      sampleCount30d,
      now,
    });

    if (decision.skipReason === "quiet_hours" && decision.actualValue !== null) {
      alertsSkippedQuiet += 1;
      await insertAlertLog(env.DB, {
        ruleId: rule.id,
        ruleName: rule.name,
        channelId: null,
        channelName: null,
        bank: rule.bank,
        currency: rule.currency,
        rateField: rule.rateField,
        actualValue: decision.actualValue,
        threshold: rule.threshold,
        status: "skipped_quiet",
        errorMessage: "处于静默时段，已跳过推送",
      });
      await updateRuleEvaluationState(env.DB, {
        id: rule.id,
        conditionMet: decision.conditionMet,
      });
      continue;
    }

    if (!decision.shouldNotify || decision.actualValue === null) {
      if (decision.conditionMet !== rule.lastConditionMet) {
        await updateRuleEvaluationState(env.DB, {
          id: rule.id,
          conditionMet: decision.conditionMet,
        });
      }
      continue;
    }

    const message = buildAlertMessage({
      rule,
      quote,
      actualValue: decision.actualValue,
      pctChange: decision.pctChange,
      min30dValue,
      dashboardUrl: options.dashboardOrigin,
    });

    let anySent = false;
    const encryptionKey = env.ENCRYPTION_KEY?.trim() ?? "";

    for (const channelId of rule.channelIds) {
      const channel = channelMap.get(channelId);
      if (!channel || channel.enabled !== 1) continue;

      try {
        if (!encryptionKey) {
          throw new Error("ENCRYPTION_KEY secret is not configured");
        }
        await dispatchToChannel(channel, message, encryptionKey, env.NOTIFY_HUB);
        anySent = true;
        alertsSent += 1;
        await insertAlertLog(env.DB, {
          ruleId: rule.id,
          ruleName: rule.name,
          channelId: channel.id,
          channelName: channel.name,
          bank: rule.bank,
          currency: rule.currency,
          rateField: rule.rateField,
          actualValue: decision.actualValue,
          threshold: rule.threshold,
          status: "sent",
          errorMessage: null,
        });
      } catch (err) {
        alertsFailed += 1;
        await insertAlertLog(env.DB, {
          ruleId: rule.id,
          ruleName: rule.name,
          channelId: channel.id,
          channelName: channel.name,
          bank: rule.bank,
          currency: rule.currency,
          rateField: rule.rateField,
          actualValue: decision.actualValue,
          threshold: rule.threshold,
          status: "failed",
          errorMessage: err instanceof Error ? err.message : String(err),
        });
      }
    }

    await updateRuleEvaluationState(env.DB, {
      id: rule.id,
      conditionMet: true,
      triggeredAt: anySent ? attemptAt : undefined,
    });
  }

  const summary: SyncRunSummary = {
    fetchedAt: attemptAt,
    sources: fetchResults.map((r) => ({
      bank: r.bank,
      ok: r.ok,
      rowCount: r.quotes.length,
      latencyMs: r.latencyMs,
      error: r.error,
    })),
    insertedRates: saveStats.inserted,
    skippedUnchanged: saveStats.skippedUnchanged,
    rejectedAnomalies: saveStats.rejectedAnomalies,
    evaluatedRules: rules.length,
    alertsSent,
    alertsFailed,
    alertsSkippedQuiet,
  };

  console.log(JSON.stringify({ event: "fx_sync_complete", ...summary }));
  return summary;
}
