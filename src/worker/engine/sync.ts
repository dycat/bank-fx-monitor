import type {
  BarkChannelConfig,
  FxRateQuote,
  NotifyHubChannelConfig,
  ReferenceRateRecord,
  SmtpChannelConfig,
} from "../../shared/types";
import { fetchAllBankRates } from "../adapters";
import {
  extractBocConversionReferences,
  fetchCfetsParityRates,
} from "../adapters/cfets";
import {
  get30DayStats,
  getBaselineRate24h,
  insertAlertLog,
  listChannels,
  listEnabledRules,
  saveRatesWithChangeDetection,
  updateRuleEvaluationState,
  upsertReferenceRates,
  upsertSourceStatus,
  type ChannelRow,
} from "../db/repository";
import type { WorkerEnv } from "../env";
import { decryptSecret } from "../lib/crypto";
import { sendBarkNotification } from "../notifiers/bark";
import { sendNotifyHubNotification } from "../notifiers/notifyHub";
import { sendSmtpNotification } from "../notifiers/smtp";
import type { AlertMessagePayload } from "../notifiers/types";
import {
  buildAlertMessage,
  evaluateRuleDecision,
  extractRateValue,
} from "./evaluator";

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
  referenceRatesUpserted: number;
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

  // Read prior 30-day baselines BEFORE inserting current quotes so fresh 30d-low breakouts
  // compute a true negative pctChange against the prior window minimum.
  const priorStats30d = await get30DayStats(env.DB, now);
  const saveStats = await saveRatesWithChangeDetection(env.DB, allQuotes);
  const quoteMap = new Map<string, FxRateQuote>();
  for (const quote of saveStats.acceptedQuotes) {
    quoteMap.set(`${quote.bank}:${quote.currency}`, quote);
  }

  // Sync official central parity (CFETS) + BOC conversion rate fallback non-fatally
  let referenceRatesUpserted = 0;
  try {
    const refs: ReferenceRateRecord[] = [];
    try {
      const cfetsRefs = await fetchCfetsParityRates();
      refs.push(...cfetsRefs);
    } catch (err) {
      console.warn(
        JSON.stringify({
          event: "cfets_parity_fetch_failed",
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    refs.push(...extractBocConversionReferences(saveStats.acceptedQuotes));
    if (refs.length > 0) {
      referenceRatesUpserted = await upsertReferenceRates(env.DB, refs);
    }
  } catch (err) {
    console.warn(
      JSON.stringify({
        event: "reference_rates_upsert_failed",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  }

  const [rules, channels] = await Promise.all([
    listEnabledRules(env.DB),
    listChannels(env.DB),
  ]);
  const channelMap = new Map(channels.map((ch) => [ch.id, ch]));
  const priorStats30dMap = new Map(
    priorStats30d.map((s) => [`${s.bank}:${s.currency}`, s]),
  );

  let alertsSent = 0;
  let alertsFailed = 0;
  let alertsSkippedQuiet = 0;

  for (const rule of rules) {
    const key = `${rule.bank}:${rule.currency}`;
    const quote = quoteMap.get(key);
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
      const s = priorStats30dMap.get(key);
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
      if (
        saveStats.insertedKeys.has(key) &&
        extractRateValue(quote, rule.rateField) !== null
      ) {
        sampleCount30d += 1;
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
      triggeredValue: anySent ? decision.actualValue : undefined,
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
    referenceRatesUpserted,
    evaluatedRules: rules.length,
    alertsSent,
    alertsFailed,
    alertsSkippedQuiet,
  };

  console.log(JSON.stringify({ event: "fx_sync_complete", ...summary }));
  return summary;
}
