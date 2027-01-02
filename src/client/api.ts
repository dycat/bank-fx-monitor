import type {
  AlertLogEntry,
  AuthUser,
  BankCode,
  ChannelType,
  FxRateRecord,
  MonitorRule,
  NotificationChannelView,
  Rate30DayStats,
  ReferenceRateRecord,
  SourceStatus,
  SpreadHistoryStats,
} from "../shared/types";

export interface AuthMeResponse extends AuthUser {
  authConfigured: boolean;
}

export interface LatestRatesResponse {
  sources: SourceStatus[];
  rates: FxRateRecord[];
  stats30d: Rate30DayStats[];
  referenceRates?: ReferenceRateRecord[];
  spreadStats30d?: SpreadHistoryStats[];
}

export interface HistoryResponse {
  bank: BankCode;
  currency: string;
  range: string;
  history: FxRateRecord[];
  referenceHistory?: ReferenceRateRecord[];
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiError(
      typeof data.error === "string"
        ? data.error
        : `请求失败 (HTTP ${res.status})`,
      res.status,
    );
  }
  return data as T;
}

export const api = {
  getAuthMe: () => requestJson<AuthMeResponse>("/api/auth/me"),
  login: (password: string) =>
    requestJson<{ ok: boolean }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ password }),
    }),
  logout: () =>
    requestJson<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),

  getLatestRates: () => requestJson<LatestRatesResponse>("/api/rates/latest"),
  getHistory: (bank: BankCode, currency: string, range: string) =>
    requestJson<HistoryResponse>(
      `/api/rates/history?bank=${encodeURIComponent(bank)}&currency=${encodeURIComponent(currency)}&range=${encodeURIComponent(range)}`,
    ),
  refreshRates: () =>
    requestJson<{
      insertedRates: number;
      alertsSent: number;
      sources: Array<{ bank: string; ok: boolean; error: string | null }>;
    }>("/api/rates/refresh", { method: "POST" }),

  listRules: () => requestJson<{ rules: MonitorRule[] }>("/api/rules"),
  createRule: (payload: Record<string, unknown>) =>
    requestJson<{ rule: MonitorRule }>("/api/rules", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateRule: (id: string, payload: Record<string, unknown>) =>
    requestJson<{ rule: MonitorRule }>(`/api/rules/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deleteRule: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/rules/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  listChannels: () =>
    requestJson<{ channels: NotificationChannelView[] }>("/api/channels"),
  createChannel: (payload: {
    name: string;
    type: ChannelType;
    config: Record<string, unknown>;
    secret: string;
    enabled: boolean;
  }) =>
    requestJson<{ channel: NotificationChannelView }>("/api/channels", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateChannel: (
    id: string,
    payload: {
      name: string;
      config: Record<string, unknown>;
      secret?: string;
      enabled: boolean;
    },
  ) =>
    requestJson<{ channel: NotificationChannelView }>(
      `/api/channels/${encodeURIComponent(id)}`,
      {
        method: "PUT",
        body: JSON.stringify(payload),
      },
    ),
  deleteChannel: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/channels/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  testChannel: (id: string) =>
    requestJson<{ ok: boolean; message?: string; error?: string }>(
      `/api/channels/${encodeURIComponent(id)}/test`,
      { method: "POST" },
    ),

  listAlertLogs: (limit = 100) =>
    requestJson<{ logs: AlertLogEntry[] }>(`/api/logs/alerts?limit=${limit}`),
};
