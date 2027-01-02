import {
  BANKS,
  OPERATOR_LABELS,
  RATE_FIELD_LABELS,
  type FxRateQuote,
  type MonitorRule,
  type RateField,
  type RuleOperator,
} from "../../shared/types";
import type { AlertMessagePayload } from "../notifiers/types";
import { round4 } from "../adapters/validation";

export function parseRuleThreshold(
  operator: RuleOperator,
  raw: unknown,
): number {
  if (raw === null || raw === undefined || typeof raw === "boolean") {
    throw new Error(
      operator === "low_30d"
        ? "30天低点容差需为 0 至 10 之间的百分比（如 0 或 0.2）"
        : "目标阈值必须为大于 0 的数字",
    );
  }
  if (typeof raw === "string" && raw.trim().length === 0) {
    throw new Error(
      operator === "low_30d"
        ? "30天低点容差需为 0 至 10 之间的百分比（如 0 或 0.2）"
        : "目标阈值必须为大于 0 的数字",
    );
  }
  const threshold = Number(raw);
  if (operator === "low_30d") {
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 10) {
      throw new Error("30天低点容差需为 0 至 10 之间的百分比（如 0 或 0.2）");
    }
    return threshold;
  }
  if (!Number.isFinite(threshold) || threshold <= 0) {
    throw new Error("目标阈值必须为大于 0 的数字");
  }
  return threshold;
}

export function extractRateValue(
  quote: FxRateQuote,
  field: RateField,
): number | null {
  switch (field) {
    case "spot_buy":
      return quote.spotBuy;
    case "cash_buy":
      return quote.cashBuy;
    case "spot_sell":
      return quote.spotSell;
    case "cash_sell":
      return quote.cashSell;
    case "middle_rate":
      return quote.middleRate;
  }
}

function parseHhMmToMinutes(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

function getLocalMinutesOfDay(date: Date, timeZone: string): number {
  try {
    const formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const parts = formatter.formatToParts(date);
    const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
    const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
    return (hour % 24) * 60 + minute;
  } catch {
    return date.getUTCHours() * 60 + date.getUTCMinutes();
  }
}

export function isWithinQuietHours(
  now: Date,
  quietStart: string | null,
  quietEnd: string | null,
  timeZone = "Asia/Shanghai",
): boolean {
  const start = parseHhMmToMinutes(quietStart);
  const end = parseHhMmToMinutes(quietEnd);
  if (start === null || end === null || start === end) return false;

  const current = getLocalMinutesOfDay(now, timeZone);
  if (start < end) {
    return current >= start && current < end;
  }
  // Overnight wrap (e.g. 23:00 -> 07:00)
  return current >= start || current < end;
}

export type AlertSkipReason =
  | "disabled"
  | "missing_rate"
  | "missing_baseline"
  | "condition_not_met"
  | "edge_already_met"
  | "same_price"
  | "cooldown"
  | "quiet_hours";

export interface RuleDecision {
  conditionMet: boolean;
  shouldNotify: boolean;
  actualValue: number | null;
  pctChange: number | null;
  skipReason?: AlertSkipReason;
}

export function evaluateRuleDecision(params: {
  rule: MonitorRule;
  quote: FxRateQuote;
  baselineValue: number | null;
  min30dValue?: number | null;
  sampleCount30d?: number;
  now: Date;
}): RuleDecision {
  const {
    rule,
    quote,
    baselineValue,
    min30dValue = null,
    sampleCount30d = 0,
    now,
  } = params;

  if (!rule.enabled) {
    return {
      conditionMet: false,
      shouldNotify: false,
      actualValue: null,
      pctChange: null,
      skipReason: "disabled",
    };
  }

  const actualValue = extractRateValue(quote, rule.rateField);
  if (actualValue === null || !Number.isFinite(actualValue)) {
    return {
      conditionMet: false,
      shouldNotify: false,
      actualValue: null,
      pctChange: null,
      skipReason: "missing_rate",
    };
  }

  let conditionMet = false;
  let pctChange: number | null = null;

  if (rule.operator === "gte") {
    conditionMet = actualValue >= rule.threshold;
  } else if (rule.operator === "lte") {
    conditionMet = actualValue <= rule.threshold;
  } else if (rule.operator === "pct_up" || rule.operator === "pct_down") {
    if (baselineValue === null || baselineValue <= 0) {
      return {
        conditionMet: false,
        shouldNotify: false,
        actualValue,
        pctChange: null,
        skipReason: "missing_baseline",
      };
    }
    pctChange = round4(((actualValue - baselineValue) / baselineValue) * 100);
    conditionMet =
      rule.operator === "pct_up"
        ? pctChange >= rule.threshold
        : pctChange <= -rule.threshold;
  } else if (rule.operator === "low_30d") {
    if (sampleCount30d < 2 || min30dValue === null || min30dValue <= 0) {
      return {
        conditionMet: false,
        shouldNotify: false,
        actualValue,
        pctChange: null,
        skipReason: "missing_baseline",
      };
    }
    const tolerancePct = Math.max(0, rule.threshold);
    pctChange = round4(((actualValue - min30dValue) / min30dValue) * 100);
    conditionMet = actualValue <= min30dValue * (1 + tolerancePct / 100);
  }

  if (!conditionMet) {
    return {
      conditionMet: false,
      shouldNotify: false,
      actualValue,
      pctChange,
      skipReason: "condition_not_met",
    };
  }

  if (rule.triggerMode === "edge" && rule.lastConditionMet) {
    return {
      conditionMet: true,
      shouldNotify: false,
      actualValue,
      pctChange,
      skipReason: "edge_already_met",
    };
  }

  if (
    rule.dedupSamePrice === true &&
    rule.lastTriggeredValue !== null &&
    rule.lastTriggeredValue !== undefined &&
    Number.isFinite(rule.lastTriggeredValue) &&
    Math.abs(actualValue - rule.lastTriggeredValue) < 1e-6
  ) {
    return {
      conditionMet: true,
      shouldNotify: false,
      actualValue,
      pctChange,
      skipReason: "same_price",
    };
  }

  if (rule.lastTriggeredAt) {
    const lastMs = Date.parse(rule.lastTriggeredAt);
    const cooldownMs = Math.max(0, rule.cooldownMinutes) * 60_000;
    if (Number.isFinite(lastMs) && now.getTime() - lastMs < cooldownMs) {
      return {
        conditionMet: true,
        shouldNotify: false,
        actualValue,
        pctChange,
        skipReason: "cooldown",
      };
    }
  }

  if (
    isWithinQuietHours(now, rule.quietStart, rule.quietEnd, rule.timezone)
  ) {
    return {
      conditionMet: true,
      shouldNotify: false,
      actualValue,
      pctChange,
      skipReason: "quiet_hours",
    };
  }

  return {
    conditionMet: true,
    shouldNotify: true,
    actualValue,
    pctChange,
  };
}

export function buildAlertMessage(params: {
  rule: MonitorRule;
  quote: FxRateQuote;
  actualValue: number;
  pctChange: number | null;
  min30dValue?: number | null;
  dashboardUrl?: string;
}): AlertMessagePayload {
  const { rule, quote, actualValue, pctChange, min30dValue, dashboardUrl } = params;
  const bankName = BANKS[quote.bank].name;
  const rateFieldLabel = RATE_FIELD_LABELS[rule.rateField];
  const operatorLabel = OPERATOR_LABELS[rule.operator];
  const unitVal = round4(actualValue / quote.unit);
  const thresholdText =
    rule.operator === "low_30d"
      ? `30天低点${min30dValue ? ` ${min30dValue}` : ""}（容差 ${rule.threshold}%）`
      : rule.operator === "pct_up" || rule.operator === "pct_down"
        ? `${operatorLabel} ${rule.threshold}%`
        : `${operatorLabel} ${rule.threshold}`;

  const lines = [
    `规则：${rule.name}`,
    `银行：${bankName}`,
    `币种：${quote.currencyName} (${quote.currency})`,
    `${rateFieldLabel}：${actualValue}（每 ${quote.unit} 外币 / 折合 1 外币 = ${unitVal}）`,
    `触发条件：${thresholdText}`,
  ];
  if (pctChange !== null) {
    const label = rule.operator === "low_30d" ? "距30天低点" : "24h 变化";
    lines.push(`${label}：${pctChange >= 0 ? "+" : ""}${pctChange}%`);
  }
  lines.push(`牌价发布时间：${quote.publishedAt}`);

  return {
    title: `[结售汇提醒] ${bankName} ${quote.currency} ${rateFieldLabel} ${actualValue}`,
    body: lines.join("\n"),
    bankName,
    currency: quote.currency,
    currencyName: quote.currencyName,
    rateFieldLabel,
    actualValue,
    thresholdText,
    publishedAt: quote.publishedAt,
    dashboardUrl,
  };
}
