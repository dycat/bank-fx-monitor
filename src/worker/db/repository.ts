import {
  BANK_LIST,
  type AlertLogEntry,
  type AlertStatus,
  type BankCode,
  type BarkChannelConfig,
  type ChannelType,
  type FxRateQuote,
  type FxRateRecord,
  type MonitorRule,
  type NotificationChannelView,
  type NotifyHubChannelConfig,
  type RateField,
  type ReferenceRateRecord,
  type ReferenceRateSource,
  type RuleOperator,
  type SmtpChannelConfig,
  type SourceStatus,
  type SpreadHistoryStats,
  type TriggerMode,
} from "../../shared/types";
import { computeSpreadHistoryStats } from "../../shared/analytics";
import { isAnomalousRateJump } from "../adapters/validation";

interface RateRow {
  id: number;
  bank: BankCode;
  currency: string;
  currency_name: string;
  unit: number;
  spot_buy: number | null;
  cash_buy: number | null;
  spot_sell: number | null;
  cash_sell: number | null;
  middle_rate: number | null;
  published_at: string;
  fetched_at: string;
}

interface SourceStatusRow {
  bank: BankCode;
  status: "ok" | "error";
  last_attempt_at: string;
  last_success_at: string | null;
  last_published_at: string | null;
  latency_ms: number;
  row_count: number;
  last_error: string | null;
}

interface RuleRow {
  id: string;
  name: string;
  bank: BankCode;
  currency: string;
  rate_field: RateField;
  operator: RuleOperator;
  threshold: number;
  trigger_mode: TriggerMode;
  cooldown_minutes: number;
  quiet_start: string | null;
  quiet_end: string | null;
  timezone: string;
  channel_ids: string;
  enabled: number;
  dedup_same_price?: number;
  last_triggered_at: string | null;
  last_triggered_value?: number | null;
  last_condition_met: number;
  created_at: string;
  updated_at: string;
}

export interface ChannelRow {
  id: string;
  name: string;
  type: ChannelType;
  config_json: string;
  secret_ciphertext: string;
  secret_iv: string;
  enabled: number;
  last_tested_at: string | null;
  last_test_status: "ok" | "error" | null;
  last_test_error: string | null;
  created_at: string;
  updated_at: string;
}

interface AlertLogRow {
  id: number;
  rule_id: string;
  rule_name: string;
  channel_id: string | null;
  channel_name: string | null;
  bank: BankCode;
  currency: string;
  rate_field: RateField;
  actual_value: number;
  threshold: number;
  status: AlertStatus;
  error_message: string | null;
  created_at: string;
}

function mapRateRow(row: RateRow): FxRateRecord {
  return {
    id: row.id,
    bank: row.bank,
    currency: row.currency,
    currencyName: row.currency_name,
    unit: row.unit,
    spotBuy: row.spot_buy,
    cashBuy: row.cash_buy,
    spotSell: row.spot_sell,
    cashSell: row.cash_sell,
    middleRate: row.middle_rate,
    publishedAt: row.published_at,
    fetchedAt: row.fetched_at,
  };
}

function mapRuleRow(row: RuleRow): MonitorRule {
  let channelIds: string[] = [];
  try {
    const parsed = JSON.parse(row.channel_ids);
    if (Array.isArray(parsed)) {
      channelIds = parsed.filter((id): id is string => typeof id === "string");
    }
  } catch {
    channelIds = [];
  }

  return {
    id: row.id,
    name: row.name,
    bank: row.bank,
    currency: row.currency,
    rateField: row.rate_field,
    operator: row.operator,
    threshold: row.threshold,
    triggerMode: row.trigger_mode,
    cooldownMinutes: row.cooldown_minutes,
    quietStart: row.quiet_start,
    quietEnd: row.quiet_end,
    timezone: row.timezone,
    channelIds,
    enabled: row.enabled === 1,
    dedupSamePrice: row.dedup_same_price !== 0,
    lastTriggeredAt: row.last_triggered_at,
    lastTriggeredValue:
      row.last_triggered_value !== undefined ? row.last_triggered_value : null,
    lastConditionMet: row.last_condition_met === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapChannelRowToView(row: ChannelRow): NotificationChannelView {
  const config = JSON.parse(row.config_json) as
    | BarkChannelConfig
    | SmtpChannelConfig
    | NotifyHubChannelConfig;
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    config,
    hasSecret: Boolean(row.secret_ciphertext),
    secretHint: row.secret_ciphertext ? "已加密存储" : "未设置",
    enabled: row.enabled === 1,
    lastTestedAt: row.last_tested_at,
    lastTestStatus: row.last_test_status,
    lastTestError: row.last_test_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapAlertLogRow(row: AlertLogRow): AlertLogEntry {
  return {
    id: row.id,
    ruleId: row.rule_id,
    ruleName: row.rule_name,
    channelId: row.channel_id,
    channelName: row.channel_name,
    bank: row.bank,
    currency: row.currency,
    rateField: row.rate_field,
    actualValue: row.actual_value,
    threshold: row.threshold,
    status: row.status,
    errorMessage: row.error_message,
    createdAt: row.created_at,
  };
}

function ratesEqual(a: FxRateRecord, b: FxRateQuote): boolean {
  return (
    a.spotBuy === b.spotBuy &&
    a.cashBuy === b.cashBuy &&
    a.spotSell === b.spotSell &&
    a.cashSell === b.cashSell &&
    a.middleRate === b.middleRate &&
    a.publishedAt === b.publishedAt
  );
}

export async function getLatestRates(db: D1Database): Promise<FxRateRecord[]> {
  const { results } = await db
    .prepare(
      `SELECT r.*
       FROM fx_rates r
       INNER JOIN (
         SELECT bank, currency, MAX(id) AS max_id
         FROM fx_rates
         GROUP BY bank, currency
       ) latest ON r.id = latest.max_id
       ORDER BY r.currency ASC, r.bank ASC`,
    )
    .all<RateRow>();

  return results.map(mapRateRow);
}

export async function getRateHistory(
  db: D1Database,
  params: { bank: BankCode; currency: string; sinceIso: string; limit?: number },
): Promise<FxRateRecord[]> {
  const limit = Math.min(Math.max(params.limit ?? 500, 1), 2000);
  const { results } = await db
    .prepare(
      `SELECT *
       FROM fx_rates
       WHERE bank = ? AND currency = ? AND fetched_at >= ?
       ORDER BY fetched_at ASC
       LIMIT ?`,
    )
    .bind(params.bank, params.currency.toUpperCase(), params.sinceIso, limit)
    .all<RateRow>();

  return results.map(mapRateRow);
}

export async function getBaselineRate24h(
  db: D1Database,
  bank: BankCode,
  currency: string,
  field: RateField,
  now: Date,
): Promise<number | null> {
  const targetIso = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const row = await db
    .prepare(
      `SELECT spot_buy, cash_buy, spot_sell, cash_sell, middle_rate
       FROM fx_rates
       WHERE bank = ? AND currency = ? AND fetched_at <= ?
       ORDER BY fetched_at DESC
       LIMIT 1`,
    )
    .bind(bank, currency, targetIso)
    .first<Pick<RateRow, "spot_buy" | "cash_buy" | "spot_sell" | "cash_sell" | "middle_rate">>();

  if (!row) return null;
  return row[field];
}

interface Stats30dRow {
  bank: BankCode;
  currency: string;
  min_spot_sell: number | null;
  max_spot_sell: number | null;
  min_spot_buy: number | null;
  max_spot_buy: number | null;
  min_cash_sell: number | null;
  min_cash_buy: number | null;
  min_middle_rate: number | null;
  sample_count: number;
  spot_sell_count: number;
  spot_buy_count: number;
  cash_sell_count: number;
  cash_buy_count: number;
  middle_rate_count: number;
  first_fetched_at: string | null;
}

export async function get30DayStats(
  db: D1Database,
  now: Date = new Date(),
): Promise<
  Array<{
    bank: BankCode;
    currency: string;
    minSpotSell: number | null;
    maxSpotSell: number | null;
    minSpotBuy: number | null;
    maxSpotBuy: number | null;
    minCashSell: number | null;
    minCashBuy: number | null;
    minMiddleRate: number | null;
    sampleCount: number;
    spotSellCount: number;
    spotBuyCount: number;
    cashSellCount: number;
    cashBuyCount: number;
    middleRateCount: number;
    firstFetchedAt: string | null;
  }>
> {
  const sinceIso = new Date(
    now.getTime() - 30 * 24 * 60 * 60 * 1000,
  ).toISOString();

  const { results } = await db
    .prepare(
      `SELECT
         bank,
         currency,
         MIN(spot_sell) AS min_spot_sell,
         MAX(spot_sell) AS max_spot_sell,
         MIN(spot_buy) AS min_spot_buy,
         MAX(spot_buy) AS max_spot_buy,
         MIN(cash_sell) AS min_cash_sell,
         MIN(cash_buy) AS min_cash_buy,
         MIN(middle_rate) AS min_middle_rate,
         COUNT(*) AS sample_count,
         COUNT(spot_sell) AS spot_sell_count,
         COUNT(spot_buy) AS spot_buy_count,
         COUNT(cash_sell) AS cash_sell_count,
         COUNT(cash_buy) AS cash_buy_count,
         COUNT(middle_rate) AS middle_rate_count,
         MIN(fetched_at) AS first_fetched_at
       FROM fx_rates
       WHERE fetched_at >= ?
       GROUP BY bank, currency`,
    )
    .bind(sinceIso)
    .all<Stats30dRow>();

  return results.map((r) => ({
    bank: r.bank,
    currency: r.currency,
    minSpotSell: r.min_spot_sell,
    maxSpotSell: r.max_spot_sell,
    minSpotBuy: r.min_spot_buy,
    maxSpotBuy: r.max_spot_buy,
    minCashSell: r.min_cash_sell,
    minCashBuy: r.min_cash_buy,
    minMiddleRate: r.min_middle_rate,
    sampleCount: Number(r.sample_count ?? 0),
    spotSellCount: Number(r.spot_sell_count ?? 0),
    spotBuyCount: Number(r.spot_buy_count ?? 0),
    cashSellCount: Number(r.cash_sell_count ?? 0),
    cashBuyCount: Number(r.cash_buy_count ?? 0),
    middleRateCount: Number(r.middle_rate_count ?? 0),
    firstFetchedAt: r.first_fetched_at,
  }));
}

/**
 * Inserts changed quotes while rejecting anomalous jumps (>25%) against the previous valid quote.
 */
export async function saveRatesWithChangeDetection(
  db: D1Database,
  quotes: FxRateQuote[],
): Promise<{
  inserted: number;
  skippedUnchanged: number;
  rejectedAnomalies: number;
  acceptedQuotes: FxRateQuote[];
  insertedKeys: Set<string>;
}> {
  const latestRows = await getLatestRates(db);
  const latestMap = new Map<string, FxRateRecord>();
  for (const row of latestRows) {
    latestMap.set(`${row.bank}:${row.currency}`, row);
  }

  let inserted = 0;
  let skippedUnchanged = 0;
  let rejectedAnomalies = 0;
  const acceptedQuotes: FxRateQuote[] = [];
  const insertedKeys = new Set<string>();
  const statements: D1PreparedStatement[] = [];

  for (const quote of quotes) {
    const key = `${quote.bank}:${quote.currency}`;
    const prev = latestMap.get(key);

    if (prev) {
      const anomalous =
        isAnomalousRateJump(prev.spotBuy, quote.spotBuy) ||
        isAnomalousRateJump(prev.spotSell, quote.spotSell) ||
        isAnomalousRateJump(prev.cashBuy, quote.cashBuy) ||
        isAnomalousRateJump(prev.cashSell, quote.cashSell);

      if (anomalous) {
        rejectedAnomalies += 1;
        continue;
      }

      acceptedQuotes.push(quote);
      if (ratesEqual(prev, quote)) {
        skippedUnchanged += 1;
        continue;
      }
    } else {
      acceptedQuotes.push(quote);
    }

    statements.push(
      db
        .prepare(
          `INSERT INTO fx_rates (
            bank, currency, currency_name, unit,
            spot_buy, cash_buy, spot_sell, cash_sell, middle_rate,
            published_at, fetched_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          quote.bank,
          quote.currency,
          quote.currencyName,
          quote.unit,
          quote.spotBuy,
          quote.cashBuy,
          quote.spotSell,
          quote.cashSell,
          quote.middleRate,
          quote.publishedAt,
          quote.fetchedAt,
        ),
    );
    insertedKeys.add(key);
    inserted += 1;
  }

  if (statements.length > 0) {
    await db.batch(statements);
  }

  return {
    inserted,
    skippedUnchanged,
    rejectedAnomalies,
    acceptedQuotes,
    insertedKeys,
  };
}

export async function pruneOldRates(
  db: D1Database,
  retentionDays: number,
): Promise<number> {
  const cutoffIso = new Date(
    Date.now() - Math.max(7, retentionDays) * 24 * 60 * 60 * 1000,
  ).toISOString();
  const result = await db
    .prepare(`DELETE FROM fx_rates WHERE fetched_at < ?`)
    .bind(cutoffIso)
    .run();
  return result.meta.changes ?? 0;
}

export async function getSourceStatuses(db: D1Database): Promise<SourceStatus[]> {
  const { results } = await db
    .prepare(`SELECT * FROM source_status`)
    .all<SourceStatusRow>();
  const map = new Map(results.map((r) => [r.bank, r]));

  return BANK_LIST.map((meta) => {
    const row = map.get(meta.code);
    if (!row) {
      return {
        bank: meta.code,
        status: "never",
        lastAttemptAt: null,
        lastSuccessAt: null,
        lastPublishedAt: null,
        latencyMs: 0,
        rowCount: 0,
        lastError: null,
      };
    }
    return {
      bank: row.bank,
      status: row.status,
      lastAttemptAt: row.last_attempt_at,
      lastSuccessAt: row.last_success_at,
      lastPublishedAt: row.last_published_at,
      latencyMs: row.latency_ms,
      rowCount: row.row_count,
      lastError: row.last_error,
    };
  });
}

export async function upsertSourceStatus(
  db: D1Database,
  params: {
    bank: BankCode;
    ok: boolean;
    attemptAt: string;
    publishedAt: string | null;
    latencyMs: number;
    rowCount: number;
    error: string | null;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO source_status (
         bank, status, last_attempt_at, last_success_at,
         last_published_at, latency_ms, row_count, last_error
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(bank) DO UPDATE SET
         status = excluded.status,
         last_attempt_at = excluded.last_attempt_at,
         last_success_at = CASE WHEN excluded.status = 'ok' THEN excluded.last_success_at ELSE source_status.last_success_at END,
         last_published_at = CASE WHEN excluded.status = 'ok' THEN excluded.last_published_at ELSE source_status.last_published_at END,
         latency_ms = excluded.latency_ms,
         row_count = CASE WHEN excluded.status = 'ok' THEN excluded.row_count ELSE source_status.row_count END,
         last_error = excluded.last_error`,
    )
    .bind(
      params.bank,
      params.ok ? "ok" : "error",
      params.attemptAt,
      params.ok ? params.attemptAt : null,
      params.publishedAt,
      params.latencyMs,
      params.rowCount,
      params.error,
    )
    .run();
}

export async function listRules(db: D1Database): Promise<MonitorRule[]> {
  const { results } = await db
    .prepare(`SELECT * FROM monitor_rules ORDER BY created_at DESC`)
    .all<RuleRow>();
  return results.map(mapRuleRow);
}

export async function listEnabledRules(db: D1Database): Promise<MonitorRule[]> {
  const { results } = await db
    .prepare(`SELECT * FROM monitor_rules WHERE enabled = 1 ORDER BY created_at ASC`)
    .all<RuleRow>();
  return results.map(mapRuleRow);
}

export async function getRuleById(
  db: D1Database,
  id: string,
): Promise<MonitorRule | null> {
  const row = await db
    .prepare(`SELECT * FROM monitor_rules WHERE id = ?`)
    .bind(id)
    .first<RuleRow>();
  return row ? mapRuleRow(row) : null;
}

export interface UpsertRuleInput {
  name: string;
  bank: BankCode;
  currency: string;
  rateField: RateField;
  operator: RuleOperator;
  threshold: number;
  triggerMode: TriggerMode;
  cooldownMinutes: number;
  quietStart: string | null;
  quietEnd: string | null;
  timezone: string;
  channelIds: string[];
  enabled: boolean;
  dedupSamePrice: boolean;
}

export async function createRule(
  db: D1Database,
  input: UpsertRuleInput,
): Promise<MonitorRule> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO monitor_rules (
        id, name, bank, currency, rate_field, operator, threshold,
        trigger_mode, cooldown_minutes, quiet_start, quiet_end, timezone,
        channel_ids, enabled, dedup_same_price, last_triggered_at,
        last_triggered_value, last_condition_met, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, ?, ?)`,
    )
    .bind(
      id,
      input.name,
      input.bank,
      input.currency.toUpperCase(),
      input.rateField,
      input.operator,
      input.threshold,
      input.triggerMode,
      input.cooldownMinutes,
      input.quietStart,
      input.quietEnd,
      input.timezone,
      JSON.stringify(input.channelIds),
      input.enabled ? 1 : 0,
      input.dedupSamePrice ? 1 : 0,
      now,
      now,
    )
    .run();

  return (await getRuleById(db, id))!;
}

export async function updateRule(
  db: D1Database,
  id: string,
  input: UpsertRuleInput,
): Promise<MonitorRule | null> {
  const existing = await getRuleById(db, id);
  if (!existing) return null;
  const now = new Date().toISOString();
  const normalizedCurrency = input.currency.toUpperCase();

  // Reset deduplication memory whenever the rule's target or trigger condition changes
  const conditionChanged =
    existing.bank !== input.bank ||
    existing.currency !== normalizedCurrency ||
    existing.rateField !== input.rateField ||
    existing.operator !== input.operator ||
    existing.threshold !== input.threshold;

  const nextLastTriggeredValue = conditionChanged
    ? null
    : (existing.lastTriggeredValue ?? null);

  await db
    .prepare(
      `UPDATE monitor_rules SET
        name = ?, bank = ?, currency = ?, rate_field = ?, operator = ?,
        threshold = ?, trigger_mode = ?, cooldown_minutes = ?,
        quiet_start = ?, quiet_end = ?, timezone = ?,
        channel_ids = ?, enabled = ?, dedup_same_price = ?,
        last_triggered_value = ?, updated_at = ?
      WHERE id = ?`,
    )
    .bind(
      input.name,
      input.bank,
      normalizedCurrency,
      input.rateField,
      input.operator,
      input.threshold,
      input.triggerMode,
      input.cooldownMinutes,
      input.quietStart,
      input.quietEnd,
      input.timezone,
      JSON.stringify(input.channelIds),
      input.enabled ? 1 : 0,
      input.dedupSamePrice ? 1 : 0,
      nextLastTriggeredValue,
      now,
      id,
    )
    .run();

  return getRuleById(db, id);
}

export async function deleteRule(db: D1Database, id: string): Promise<boolean> {
  const res = await db
    .prepare(`DELETE FROM monitor_rules WHERE id = ?`)
    .bind(id)
    .run();
  return (res.meta.changes ?? 0) > 0;
}

export async function updateRuleEvaluationState(
  db: D1Database,
  params: {
    id: string;
    conditionMet: boolean;
    triggeredAt?: string;
    triggeredValue?: number;
  },
): Promise<void> {
  if (params.triggeredAt) {
    if (
      params.triggeredValue !== undefined &&
      Number.isFinite(params.triggeredValue)
    ) {
      await db
        .prepare(
          `UPDATE monitor_rules
           SET last_condition_met = ?, last_triggered_at = ?, last_triggered_value = ?, updated_at = ?
           WHERE id = ?`,
        )
        .bind(
          params.conditionMet ? 1 : 0,
          params.triggeredAt,
          params.triggeredValue,
          params.triggeredAt,
          params.id,
        )
        .run();
    } else {
      await db
        .prepare(
          `UPDATE monitor_rules
           SET last_condition_met = ?, last_triggered_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .bind(
          params.conditionMet ? 1 : 0,
          params.triggeredAt,
          params.triggeredAt,
          params.id,
        )
        .run();
    }
  } else {
    await db
      .prepare(
        `UPDATE monitor_rules
         SET last_condition_met = ?
         WHERE id = ?`,
      )
      .bind(params.conditionMet ? 1 : 0, params.id)
      .run();
  }
}

export async function listChannels(db: D1Database): Promise<ChannelRow[]> {
  const { results } = await db
    .prepare(`SELECT * FROM notification_channels ORDER BY created_at DESC`)
    .all<ChannelRow>();
  return results;
}

export async function getChannelRowById(
  db: D1Database,
  id: string,
): Promise<ChannelRow | null> {
  return db
    .prepare(`SELECT * FROM notification_channels WHERE id = ?`)
    .bind(id)
    .first<ChannelRow>();
}

export async function createChannelRow(
  db: D1Database,
  params: {
    name: string;
    type: ChannelType;
    configJson: string;
    secretCiphertext: string;
    secretIv: string;
    enabled: boolean;
  },
): Promise<ChannelRow> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO notification_channels (
        id, name, type, config_json, secret_ciphertext, secret_iv,
        enabled, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      params.name,
      params.type,
      params.configJson,
      params.secretCiphertext,
      params.secretIv,
      params.enabled ? 1 : 0,
      now,
      now,
    )
    .run();
  return (await getChannelRowById(db, id))!;
}

export async function updateChannelRow(
  db: D1Database,
  id: string,
  params: {
    name: string;
    configJson: string;
    secretCiphertext: string;
    secretIv: string;
    enabled: boolean;
  },
): Promise<ChannelRow | null> {
  const now = new Date().toISOString();
  await db
    .prepare(
      `UPDATE notification_channels SET
        name = ?, config_json = ?, secret_ciphertext = ?, secret_iv = ?,
        enabled = ?, updated_at = ?
      WHERE id = ?`,
    )
    .bind(
      params.name,
      params.configJson,
      params.secretCiphertext,
      params.secretIv,
      params.enabled ? 1 : 0,
      now,
      id,
    )
    .run();
  return getChannelRowById(db, id);
}

export async function deleteChannelRow(
  db: D1Database,
  id: string,
): Promise<boolean> {
  const res = await db
    .prepare(`DELETE FROM notification_channels WHERE id = ?`)
    .bind(id)
    .run();
  return (res.meta.changes ?? 0) > 0;
}

export async function updateChannelTestResult(
  db: D1Database,
  id: string,
  status: "ok" | "error",
  errorMessage: string | null,
): Promise<void> {
  const now = new Date().toISOString();
  await db
    .prepare(
      `UPDATE notification_channels
       SET last_tested_at = ?, last_test_status = ?, last_test_error = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(now, status, errorMessage, now, id)
    .run();
}

export async function insertAlertLog(
  db: D1Database,
  entry: {
    ruleId: string;
    ruleName: string;
    channelId: string | null;
    channelName: string | null;
    bank: BankCode;
    currency: string;
    rateField: RateField;
    actualValue: number;
    threshold: number;
    status: AlertStatus;
    errorMessage: string | null;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO alert_logs (
        rule_id, rule_name, channel_id, channel_name,
        bank, currency, rate_field, actual_value, threshold,
        status, error_message, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      entry.ruleId,
      entry.ruleName,
      entry.channelId,
      entry.channelName,
      entry.bank,
      entry.currency,
      entry.rateField,
      entry.actualValue,
      entry.threshold,
      entry.status,
      entry.errorMessage,
      new Date().toISOString(),
    )
    .run();
}

export async function listAlertLogs(
  db: D1Database,
  limit = 100,
): Promise<AlertLogEntry[]> {
  const safeLimit = Math.min(Math.max(limit, 1), 500);
  const { results } = await db
    .prepare(`SELECT * FROM alert_logs ORDER BY id DESC LIMIT ?`)
    .bind(safeLimit)
    .all<AlertLogRow>();
  return results.map(mapAlertLogRow);
}

interface ReferenceRateRow {
  id: number;
  source: ReferenceRateSource;
  currency: string;
  unit: number;
  rate: number;
  rate_date: string;
  published_at: string;
  fetched_at: string;
}

function mapReferenceRateRow(row: ReferenceRateRow): ReferenceRateRecord {
  return {
    source: row.source,
    currency: row.currency,
    unit: row.unit,
    rate: row.rate,
    rateDate: row.rate_date,
    publishedAt: row.published_at,
    fetchedAt: row.fetched_at,
  };
}

export async function upsertReferenceRates(
  db: D1Database,
  refs: ReferenceRateRecord[],
): Promise<number> {
  if (refs.length === 0) return 0;

  const statements = refs.map((ref) =>
    db
      .prepare(
        `INSERT INTO fx_reference_rates (
          source, currency, unit, rate, rate_date, published_at, fetched_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source, currency, rate_date) DO UPDATE SET
          unit = excluded.unit,
          rate = excluded.rate,
          published_at = excluded.published_at,
          fetched_at = excluded.fetched_at`,
      )
      .bind(
        ref.source,
        ref.currency.toUpperCase(),
        ref.unit,
        ref.rate,
        ref.rateDate,
        ref.publishedAt,
        ref.fetchedAt,
      ),
  );

  // Batch in chunks of 50 to stay well within D1 statement batch limits
  const chunkSize = 50;
  for (let i = 0; i < statements.length; i += chunkSize) {
    await db.batch(statements.slice(i, i + chunkSize));
  }

  return refs.length;
}

export async function getLatestReferenceRates(
  db: D1Database,
): Promise<ReferenceRateRecord[]> {
  const { results } = await db
    .prepare(
      `SELECT r.*
       FROM fx_reference_rates r
       INNER JOIN (
         SELECT source, currency, MAX(rate_date) AS max_date
         FROM fx_reference_rates
         GROUP BY source, currency
       ) latest
         ON r.source = latest.source
        AND r.currency = latest.currency
        AND r.rate_date = latest.max_date
       ORDER BY r.currency ASC, r.source ASC`,
    )
    .all<ReferenceRateRow>();

  return results.map(mapReferenceRateRow);
}

export async function getReferenceRateHistory(
  db: D1Database,
  params: {
    currency: string;
    sinceDate: string;
    limit?: number;
  },
): Promise<ReferenceRateRecord[]> {
  const currency = params.currency.toUpperCase();
  const limit = Math.min(Math.max(params.limit ?? 200, 1), 1000);
  // Include the latest pre-window parity per source so step-lines stay anchored on weekends/holidays.
  // Take the most recent `limit` rows first, then re-order ascending for chronological plotting.
  const { results } = await db
    .prepare(
      `SELECT * FROM (
         SELECT * FROM (
           SELECT * FROM fx_reference_rates
           WHERE currency = ? AND rate_date >= ?
           UNION
           SELECT r.*
           FROM fx_reference_rates r
           INNER JOIN (
             SELECT source, MAX(rate_date) AS max_date
             FROM fx_reference_rates
             WHERE currency = ? AND rate_date < ?
             GROUP BY source
           ) prev
             ON r.source = prev.source
            AND r.currency = ?
            AND r.rate_date = prev.max_date
         )
         ORDER BY rate_date DESC, source ASC
         LIMIT ?
       )
       ORDER BY rate_date ASC, source ASC`,
    )
    .bind(currency, params.sinceDate, currency, params.sinceDate, currency, limit)
    .all<ReferenceRateRow>();

  return results.map(mapReferenceRateRow);
}

interface SpreadSampleRow {
  bank: BankCode;
  currency: string;
  unit: number;
  spot_buy: number | null;
  spot_sell: number | null;
  fetched_at: string;
}

export async function get30DaySpreadStats(
  db: D1Database,
  now: Date = new Date(),
): Promise<SpreadHistoryStats[]> {
  const sinceIso = new Date(
    now.getTime() - 30 * 24 * 60 * 60 * 1000,
  ).toISOString();

  const { results } = await db
    .prepare(
      `SELECT bank, currency, unit, spot_buy, spot_sell, fetched_at
       FROM fx_rates
       WHERE fetched_at >= ?
         AND spot_buy IS NOT NULL
         AND spot_sell IS NOT NULL
       ORDER BY fetched_at ASC`,
    )
    .bind(sinceIso)
    .all<SpreadSampleRow>();

  return computeSpreadHistoryStats(
    results.map((r) => ({
      bank: r.bank,
      currency: r.currency,
      unit: r.unit,
      spotBuy: r.spot_buy,
      spotSell: r.spot_sell,
      fetchedAt: r.fetched_at,
    })),
  );
}

