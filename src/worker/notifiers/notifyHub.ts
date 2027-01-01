import type { NotifyHubChannelConfig } from "../../shared/types";
import type { AlertMessagePayload } from "./types";

const TOPIC_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const VALID_LEVELS = new Set(["time_sensitive", "normal", "silent", "sync_only"]);

function assertPublicHttpUrl(rawUrl: string, fieldName: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`notify-hub ${fieldName} must be a valid URL`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`notify-hub ${fieldName} must use http or https protocol`);
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host.endsWith(".local")
  ) {
    throw new Error(`notify-hub ${fieldName} cannot target loopback or local hosts`);
  }
  return parsed;
}

export function validateNotifyHubConfig(config: NotifyHubChannelConfig): void {
  if (config.mode !== "service_binding" && config.mode !== "http") {
    throw new Error("notify-hub mode must be service_binding or http");
  }

  const topic = typeof config.topic === "string" ? config.topic.trim() : "";
  if (!TOPIC_SLUG_RE.test(topic)) {
    throw new Error(
      "notify-hub topic 需匹配 ^[a-z0-9][a-z0-9_-]{0,63}$（如 fx-monitor）",
    );
  }

  if (config.topicName !== undefined) {
    const trimmed = config.topicName.trim();
    if (trimmed.length > 64) {
      throw new Error("notify-hub topicName 不能超过 64 个字符");
    }
  }

  if (config.level !== undefined && !VALID_LEVELS.has(config.level)) {
    throw new Error("notify-hub level 不受支持");
  }

  if (config.mode === "http") {
    const serverUrl =
      typeof config.serverUrl === "string" ? config.serverUrl.trim() : "";
    if (!serverUrl) {
      throw new Error("notify-hub serverUrl is required in http mode");
    }
    assertPublicHttpUrl(serverUrl, "serverUrl");
  }

  if (config.dashboardUrl?.trim()) {
    let parsedDash: URL;
    try {
      parsedDash = new URL(config.dashboardUrl.trim());
    } catch {
      throw new Error("notify-hub dashboardUrl must be a valid URL");
    }
    if (parsedDash.protocol !== "https:" && parsedDash.protocol !== "http:") {
      throw new Error("notify-hub dashboardUrl must use http or https protocol");
    }
  }
}

interface NotifyHubPushResponse {
  ok?: boolean;
  error?: { code?: string; message?: string };
  dispatch?: {
    total?: number;
    sent?: number;
    failed?: number;
    skipped?: number;
    results?: Array<{ ok?: boolean; skipped?: boolean; error?: string }>;
  };
}

function sanitizeOptionalHttpUrl(raw?: string): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
  } catch {
    // Omit invalid URL rather than failing the alert push
  }
  return undefined;
}

export async function sendNotifyHubNotification(
  config: NotifyHubChannelConfig,
  pushToken: string,
  payload: AlertMessagePayload,
  options: { serviceBinding?: Fetcher; fetchImpl?: typeof fetch } = {},
): Promise<void> {
  validateNotifyHubConfig(config);

  const token = pushToken.trim();
  if (!token) {
    throw new Error("notify-hub Push Token is required");
  }

  const topic = config.topic.trim();
  const waitForDispatch = config.waitForDispatch !== false;
  const query = waitForDispatch ? "?wait=true" : "";

  let endpoint: string;
  let doFetch: (input: string, init: RequestInit) => Promise<Response>;

  if (config.mode === "service_binding") {
    if (!options.serviceBinding) {
      throw new Error(
        "NOTIFY_HUB Service Binding 未配置，请检查 cloudflare.config.ts 或改用 HTTP 模式",
      );
    }
    const binding = options.serviceBinding;
    endpoint = `https://notify-hub.internal/api/v1/push/${encodeURIComponent(topic)}${query}`;
    doFetch = (input, init) => binding.fetch(input, init);
  } else {
    const baseUrl = config.serverUrl!.trim().replace(/\/+$/, "");
    endpoint = `${baseUrl}/api/v1/push/${encodeURIComponent(topic)}${query}`;
    const impl = options.fetchImpl ?? fetch;
    doFetch = (input, init) => impl(input, init);
  }

  const body: Record<string, unknown> = {
    topic,
    title: payload.title.slice(0, 200),
    body: payload.body.slice(0, 16384),
    level: config.level || "normal",
  };
  if (config.topicName?.trim()) body.topic_name = config.topicName.trim();
  if (payload.currency?.trim()) body.subtopic = payload.currency.trim().slice(0, 100);
  const targetUrl = sanitizeOptionalHttpUrl(
    config.dashboardUrl || payload.dashboardUrl,
  );
  if (targetUrl) body.url = targetUrl;

  const response = await doFetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });

  const text = await response.text();
  let parsed: NotifyHubPushResponse | null = null;
  try {
    parsed = JSON.parse(text) as NotifyHubPushResponse;
  } catch {
    // Non-JSON response body
  }

  if (!response.ok) {
    const reason =
      parsed?.error?.message || text.slice(0, 200) || `HTTP ${response.status}`;
    throw new Error(`notify-hub push failed (${response.status}): ${reason}`);
  }

  if (
    waitForDispatch &&
    parsed?.dispatch &&
    (parsed.dispatch.total ?? 0) > 0 &&
    (parsed.dispatch.sent ?? 0) === 0 &&
    (parsed.dispatch.failed ?? 0) > 0
  ) {
    const firstErr = parsed.dispatch.results?.find((r) => r.error)?.error;
    throw new Error(
      `notify-hub 下发失败 (${parsed.dispatch.failed}/${parsed.dispatch.total})${firstErr ? `: ${firstErr}` : ""}`,
    );
  }
}
