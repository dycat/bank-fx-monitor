import { describe, expect, it, vi } from "vitest";
import { sendBarkNotification } from "../src/worker/notifiers/bark";
import {
  sendSmtpNotification,
  validateSmtpConfig,
} from "../src/worker/notifiers/smtp";
import type { AlertMessagePayload } from "../src/worker/notifiers/types";

const SAMPLE_ALERT: AlertMessagePayload = {
  title: "[结售汇提醒] 兴业寰宇人生卡 USD 现汇卖出价 667.645",
  body: "规则：USD 购汇低于 668\n银行：兴业寰宇人生卡\n币种：美元 (USD)\n现汇卖出价：667.645 (每100外币)\n目标阈值：≤ 668\n发布时间：2027-01-01 10:30:00",
  bankName: "兴业寰宇人生卡",
  currency: "USD",
  currencyName: "美元",
  rateFieldLabel: "现汇卖出价（购汇）",
  actualValue: 667.645,
  thresholdText: "≤ 668",
  publishedAt: "2027-01-01 10:30:00",
  dashboardUrl: "https://fx.example.com/",
};

describe("Bark notifier", () => {
  it("POSTs JSON payload to Bark /push endpoint", async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(JSON.stringify({ code: 200, message: "success" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    await sendBarkNotification(
      {
        serverUrl: "https://api.day.app/",
        group: "FX-Monitor",
        sound: "minuet",
        level: "timeSensitive",
      },
      "my-device-key",
      SAMPLE_ALERT,
      mockFetch as unknown as typeof fetch,
    );

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://api.day.app/push");
    expect(init.method).toBe("POST");
    const parsed = JSON.parse(String(init.body));
    expect(parsed).toMatchObject({
      device_key: "my-device-key",
      title: SAMPLE_ALERT.title,
      body: SAMPLE_ALERT.body,
      group: "FX-Monitor",
      sound: "minuet",
      level: "timeSensitive",
      url: "https://fx.example.com/",
    });
  });

  it("throws when Bark returns an error code", async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({ code: 400, message: "device key invalid" }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    });

    await expect(
      sendBarkNotification(
        { serverUrl: "https://api.day.app" },
        "bad-key",
        SAMPLE_ALERT,
        mockFetch as unknown as typeof fetch,
      ),
    ).rejects.toThrow(/device key invalid/);
  });
});

describe("SMTP notifier", () => {
  it("explicitly rejects port 25 due to Cloudflare Workers outbound port restriction", () => {
    expect(() =>
      validateSmtpConfig({
        host: "smtp.example.com",
        port: 25,
        secureMode: "starttls",
        username: "user@example.com",
        from: "user@example.com",
        to: ["to@example.com"],
      }),
    ).toThrow(/25/);
  });

  it("sends multipart HTML + text email over port 465 implicit TLS", async () => {
    const mockSender = vi.fn(async () => undefined);

    await sendSmtpNotification(
      {
        host: "smtp.qq.com",
        port: 465,
        secureMode: "implicit_tls",
        username: "sender@qq.com",
        from: "sender@qq.com",
        to: ["receiver@example.com"],
      },
      "app-auth-password",
      SAMPLE_ALERT,
      mockSender,
    );

    expect(mockSender).toHaveBeenCalledTimes(1);
    const [mailerOpts, emailOpts] = mockSender.mock.calls[0] as unknown as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(mailerOpts).toMatchObject({
      host: "smtp.qq.com",
      port: 465,
      secure: true,
      startTls: false,
      credentials: {
        username: "sender@qq.com",
        password: "app-auth-password",
      },
    });
    expect(emailOpts).toMatchObject({
      from: "sender@qq.com",
      to: ["receiver@example.com"],
      subject: SAMPLE_ALERT.title,
      text: SAMPLE_ALERT.body,
    });
    expect(String(emailOpts.html)).toContain("兴业寰宇人生卡");
    expect(String(emailOpts.html)).toContain("667.645");
  });

  it("uses startTls on port 587", async () => {
    const mockSender = vi.fn(async () => undefined);

    await sendSmtpNotification(
      {
        host: "smtp.gmail.com",
        port: 587,
        secureMode: "starttls",
        username: "sender@gmail.com",
        from: "sender@gmail.com",
        to: ["receiver@example.com"],
      },
      "app-password",
      SAMPLE_ALERT,
      mockSender,
    );

    const [mailerOpts] = mockSender.mock.calls[0] as unknown as [
      Record<string, unknown>,
    ];
    expect(mailerOpts).toMatchObject({
      host: "smtp.gmail.com",
      port: 587,
      secure: false,
      startTls: true,
    });
  });
});
