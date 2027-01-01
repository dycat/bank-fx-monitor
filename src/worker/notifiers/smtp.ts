import type { EmailOptions, WorkerMailerOptions } from "worker-mailer";
import type { SmtpChannelConfig } from "../../shared/types";
import type { AlertMessagePayload } from "./types";

export type SmtpSenderFn = (
  options: WorkerMailerOptions,
  email: EmailOptions,
) => Promise<void>;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function validateSmtpConfig(config: SmtpChannelConfig): void {
  if (!config.host || !config.host.trim()) {
    throw new Error("SMTP host is required");
  }
  const host = config.host.trim().toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "0.0.0.0"
  ) {
    throw new Error("SMTP host cannot target loopback addresses");
  }

  const port = Number(config.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("SMTP port must be a valid integer between 1 and 65535");
  }
  if (port === 25) {
    throw new Error(
      "Cloudflare Workers 禁用出站 25 端口，请改用 465 (SMTPS/TLS) 或 587 (STARTTLS)",
    );
  }

  if (config.secureMode !== "implicit_tls" && config.secureMode !== "starttls") {
    throw new Error("SMTP secureMode must be implicit_tls (465) or starttls (587)");
  }

  if (!config.username || !config.username.trim()) {
    throw new Error("SMTP username is required");
  }
  if (!config.from || !config.from.includes("@")) {
    throw new Error("Valid SMTP sender email (from) is required");
  }
  if (!Array.isArray(config.to) || config.to.length === 0) {
    throw new Error("At least one SMTP recipient email is required");
  }
  for (const recipient of config.to) {
    if (!recipient || !recipient.includes("@")) {
      throw new Error(`Invalid SMTP recipient email: ${recipient}`);
    }
  }
}

function buildAlertEmailHtml(payload: AlertMessagePayload): string {
  const linkSection = payload.dashboardUrl
    ? `<p style="margin:20px 0 0;"><a href="${escapeHtml(payload.dashboardUrl)}" style="display:inline-block;padding:10px 18px;background:#0f4c5c;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;">打开结售汇监控看板</a></p>`
    : "";

  return `<!doctype html>
<html lang="zh-CN">
<body style="margin:0;padding:24px;background:#f4f6f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#14212b;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #dce3ea;border-radius:10px;padding:24px;">
    <h2 style="margin:0 0 12px;font-size:18px;color:#0f4c5c;">${escapeHtml(payload.title)}</h2>
    <table style="width:100%;border-collapse:collapse;font-size:14px;">
      <tr><td style="padding:8px 0;color:#5a6b7a;width:120px;">银行渠道</td><td style="padding:8px 0;font-weight:600;">${escapeHtml(payload.bankName)}</td></tr>
      <tr><td style="padding:8px 0;color:#5a6b7a;">币种</td><td style="padding:8px 0;font-weight:600;">${escapeHtml(payload.currencyName)} (${escapeHtml(payload.currency)})</td></tr>
      <tr><td style="padding:8px 0;color:#5a6b7a;">监控口径</td><td style="padding:8px 0;">${escapeHtml(payload.rateFieldLabel)}</td></tr>
      <tr><td style="padding:8px 0;color:#5a6b7a;">当前牌价</td><td style="padding:8px 0;font-size:18px;font-weight:700;color:#0b6e4f;">${escapeHtml(String(payload.actualValue))}</td></tr>
      <tr><td style="padding:8px 0;color:#5a6b7a;">触发条件</td><td style="padding:8px 0;">${escapeHtml(payload.thresholdText)}</td></tr>
      <tr><td style="padding:8px 0;color:#5a6b7a;">发布时间</td><td style="padding:8px 0;">${escapeHtml(payload.publishedAt)}</td></tr>
    </table>
    ${linkSection}
    <p style="margin:20px 0 0;font-size:12px;color:#7a8b99;">由 Bank FX Monitor Cloudflare Worker 自动发送，实际成交价请以银行 App 为准。</p>
  </div>
</body>
</html>`;
}

async function defaultSmtpSender(
  options: WorkerMailerOptions,
  email: EmailOptions,
): Promise<void> {
  const { WorkerMailer } = await import("worker-mailer");
  await WorkerMailer.send(options, email);
}

export async function sendSmtpNotification(
  config: SmtpChannelConfig,
  password: string,
  payload: AlertMessagePayload,
  sender: SmtpSenderFn = defaultSmtpSender,
): Promise<void> {
  validateSmtpConfig(config);
  if (!password) {
    throw new Error("SMTP password / app authorization code is required");
  }

  const secure = config.secureMode === "implicit_tls";
  const startTls = config.secureMode === "starttls";

  const mailerOptions: WorkerMailerOptions = {
    host: config.host.trim(),
    port: Number(config.port),
    secure,
    startTls,
    credentials: {
      username: config.username.trim(),
      password,
    },
    authType: ["plain", "login"],
    socketTimeoutMs: 12_000,
    responseTimeoutMs: 12_000,
  };

  const targetUrl = config.dashboardUrl?.trim() || payload.dashboardUrl?.trim();
  const enrichedPayload: AlertMessagePayload = {
    ...payload,
    dashboardUrl: targetUrl,
  };

  const emailOptions: EmailOptions = {
    from: config.from.trim(),
    to: config.to.map((addr) => addr.trim()),
    subject: enrichedPayload.title,
    text: enrichedPayload.body,
    html: buildAlertEmailHtml(enrichedPayload),
  };

  await sender(mailerOptions, emailOptions);
}
