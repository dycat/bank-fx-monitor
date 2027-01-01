import type { BarkChannelConfig } from "../../shared/types";
import type { AlertMessagePayload } from "./types";

export function validateBarkConfig(config: BarkChannelConfig): void {
  if (!config.serverUrl || typeof config.serverUrl !== "string") {
    throw new Error("Bark serverUrl is required");
  }
  let parsed: URL;
  try {
    parsed = new URL(config.serverUrl);
  } catch {
    throw new Error("Bark serverUrl must be a valid URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Bark serverUrl must use http or https protocol");
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host.endsWith(".local")
  ) {
    throw new Error("Bark serverUrl cannot target loopback or local hosts");
  }
}

export async function sendBarkNotification(
  config: BarkChannelConfig,
  deviceKey: string,
  payload: AlertMessagePayload,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  validateBarkConfig(config);
  if (!deviceKey.trim()) {
    throw new Error("Bark device key is required");
  }

  const baseUrl = config.serverUrl.replace(/\/+$/, "");
  const endpoint = `${baseUrl}/push`;

  const body: Record<string, unknown> = {
    device_key: deviceKey.trim(),
    title: payload.title,
    body: payload.body,
    group: config.group?.trim() || "FX-Monitor",
    level: config.level || "active",
  };

  if (config.sound?.trim()) body.sound = config.sound.trim();
  if (config.icon?.trim()) body.icon = config.icon.trim();
  const targetUrl = config.dashboardUrl?.trim() || payload.dashboardUrl?.trim();
  if (targetUrl) body.url = targetUrl;

  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });

  const text = await response.text();
  let parsed: { code?: number; message?: string } | null = null;
  try {
    parsed = JSON.parse(text) as { code?: number; message?: string };
  } catch {
    // Non-JSON response body
  }

  if (!response.ok || (parsed && parsed.code !== undefined && parsed.code !== 200)) {
    const reason = parsed?.message || text.slice(0, 200) || `HTTP ${response.status}`;
    throw new Error(`Bark push failed (${response.status}): ${reason}`);
  }
}
