export type BankCode = "boc" | "cib" | "cib_global";

export type RateField =
  | "spot_buy"
  | "cash_buy"
  | "spot_sell"
  | "cash_sell"
  | "middle_rate";

export type RuleOperator = "gte" | "lte" | "pct_up" | "pct_down" | "low_30d";
export type TriggerMode = "cooldown" | "edge";
export type ChannelType = "bark" | "smtp" | "notify_hub";
export type AlertStatus = "sent" | "failed" | "skipped_quiet";

export interface BankMeta {
  code: BankCode;
  name: string;
  shortName: string;
  description: string;
  derivedFrom?: BankCode;
}

export const BANKS: Record<BankCode, BankMeta> = {
  boc: {
    code: "boc",
    name: "中国银行",
    shortName: "中行",
    description: "中国银行实时外汇牌价（官网 sourcedb）",
  },
  cib: {
    code: "cib",
    name: "兴业银行",
    shortName: "兴业",
    description: "兴业银行人民币对外币挂牌价",
  },
  cib_global: {
    code: "cib_global",
    name: "兴业寰宇人生卡",
    shortName: "兴业寰宇",
    description: "基于兴业牌价 5 折点差优惠测算（购汇/结汇交易费率 5 折）",
    derivedFrom: "cib",
  },
};

export const BANK_LIST: BankMeta[] = [BANKS.boc, BANKS.cib, BANKS.cib_global];

export const RATE_FIELD_LABELS: Record<RateField, string> = {
  spot_buy: "现汇买入价（结汇）",
  cash_buy: "现钞买入价",
  spot_sell: "现汇卖出价（购汇）",
  cash_sell: "现钞卖出价",
  middle_rate: "中间价 / 折算价",
};

export const OPERATOR_LABELS: Record<RuleOperator, string> = {
  gte: "高于等于 (≥)",
  lte: "低于等于 (≤)",
  pct_up: "24h 涨幅 ≥ (%)",
  pct_down: "24h 跌幅 ≥ (%)",
  low_30d: "触及 30 天低点（容差 %）",
};

export const DEFAULT_CURRENCIES = [
  "USD",
  "HKD",
  "JPY",
  "EUR",
  "GBP",
  "AUD",
  "CAD",
  "SGD",
  "CHF",
  "NZD",
] as const;

export interface FxRateQuote {
  bank: BankCode;
  currency: string;
  currencyName: string;
  unit: number;
  spotBuy: number | null;
  cashBuy: number | null;
  spotSell: number | null;
  cashSell: number | null;
  middleRate: number | null;
  publishedAt: string;
  fetchedAt: string;
}

export interface FxRateRecord extends FxRateQuote {
  id: number;
}

export interface SourceStatus {
  bank: BankCode;
  status: "ok" | "error" | "never";
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastPublishedAt: string | null;
  latencyMs: number;
  rowCount: number;
  lastError: string | null;
}

export interface BarkChannelConfig {
  serverUrl: string;
  group?: string;
  sound?: string;
  icon?: string;
  level?: "active" | "timeSensitive" | "passive";
  dashboardUrl?: string;
}

export interface SmtpChannelConfig {
  host: string;
  port: number;
  secureMode: "implicit_tls" | "starttls";
  username: string;
  from: string;
  to: string[];
  dashboardUrl?: string;
}

export interface NotifyHubChannelConfig {
  mode: "service_binding" | "http";
  serverUrl?: string;
  topic: string;
  topicName?: string;
  level?: "time_sensitive" | "normal" | "silent" | "sync_only";
  waitForDispatch?: boolean;
  dashboardUrl?: string;
}

export interface NotificationChannelView {
  id: string;
  name: string;
  type: ChannelType;
  config: BarkChannelConfig | SmtpChannelConfig | NotifyHubChannelConfig;
  hasSecret: boolean;
  secretHint: string;
  enabled: boolean;
  lastTestedAt: string | null;
  lastTestStatus: "ok" | "error" | null;
  lastTestError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MonitorRule {
  id: string;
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
  dedupSamePrice?: boolean;
  lastTriggeredAt: string | null;
  lastTriggeredValue?: number | null;
  lastConditionMet: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AlertLogEntry {
  id: number;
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
  createdAt: string;
}

export interface AuthUser {
  authenticated: boolean;
  method: "cloudflare_access" | "password_session" | "dev_bypass" | "none";
  email: string | null;
  accessEnabled: boolean;
  passwordEnabled: boolean;
}

export interface Rate30DayStats {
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
  spotSellCount?: number;
  spotBuyCount?: number;
  cashSellCount?: number;
  cashBuyCount?: number;
  middleRateCount?: number;
  firstFetchedAt: string | null;
}

export type ReferenceRateSource = "cfets_parity" | "boc_conversion";

export interface ReferenceRateRecord {
  source: ReferenceRateSource;
  currency: string;
  unit: number;
  rate: number;
  rateDate: string;
  publishedAt: string;
  fetchedAt: string;
}

export interface SpreadHistoryStats {
  bank: BankCode;
  currency: string;
  sampleCount: number;
  minSpreadBps: number;
  avgSpreadBps: number;
  maxSpreadBps: number;
  stdSpreadBps: number;
  p15SpreadBps: number;
  p50SpreadBps?: number;
  p85SpreadBps: number;
  weekdayAvgSpreadBps: number | null;
  weekendAvgSpreadBps: number | null;
  weekdaySamples: number;
  weekendSamples: number;
}
