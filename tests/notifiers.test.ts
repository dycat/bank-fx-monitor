import { describe, expect, it, vi } from "vitest";
import { sendBarkNotification } from "../src/worker/notifiers/bark";
import {
  sendSmtpNotification,
  validateSmtpConfig,
} from "../src/worker/notifiers/smtp";
import {
  sendNotifyHubNotification,
  validateNotifyHubConfig,
} from "../src/worker/notifiers/notifyHub";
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

describe("notify-hub notifier", () => {
  it("validates topic slug, https-only public serverUrl SSRF guard, and level", () => {
    expect(() =>
      validateNotifyHubConfig({
        mode: "service_binding",
        topic: "Invalid Topic!",
      }),
    ).toThrow(/topic/i);

    for (const badUrl of [
      "",
      "http://notify.example.com",
      "https://127.0.0.1:8787",
      "https://127.0.0.2",
      "https://[::1]:8787",
      "https://[::]",
      "https://[::ffff:127.0.0.1]",
      "https://[fc00::1]",
      "https://[fd12:3456::1]",
      "https://[fe80::1]",
      "https://10.0.0.1",
      "https://172.16.0.1",
      "https://172.31.255.254",
      "https://192.168.1.1",
      "https://169.254.169.254",
      "https://100.64.0.1",
      "https://0.0.0.0",
      "https://foo.localhost",
      "https://notify.local",
      "https://notify.example.com?foo=bar",
      "https://notify.example.com#frag",
      "https://user:pass@notify.example.com",
    ]) {
      expect(
        () =>
          validateNotifyHubConfig({
            mode: "http",
            serverUrl: badUrl,
            topic: "fx-monitor",
          }),
        `expected rejection for ${badUrl}`,
      ).toThrow();
    }

    for (const okUrl of [
      "https://notify.example.com/hub/",
      "https://fc-notify.example.com",
      "https://fd-hub.workers.dev",
    ]) {
      expect(
        () =>
          validateNotifyHubConfig({
            mode: "http",
            serverUrl: okUrl,
            topic: "fx-monitor",
          }),
        `expected allow for ${okUrl}`,
      ).not.toThrow();
    }

    expect(() =>
      validateNotifyHubConfig({
        mode: "service_binding",
        topic: "fx-monitor",
        topicName: "银行结售汇监控",
        level: "time_sensitive",
        waitForDispatch: true,
      }),
    ).not.toThrow();
  });

  it("dispatches via Cloudflare Service Binding with Bearer token, redirect manual, and ?wait=true", async () => {
    const bindingFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          ok: true,
          message: { seq: 42 },
          dispatch: { total: 1, sent: 1, failed: 0, skipped: 0 },
        }),
        { status: 202, headers: { "Content-Type": "application/json" } },
      );
    });

    await sendNotifyHubNotification(
      {
        mode: "service_binding",
        topic: "fx-monitor",
        topicName: "银行结售汇监控",
        level: "time_sensitive",
        waitForDispatch: true,
      },
      "nh_push_secret_token",
      SAMPLE_ALERT,
      {
        serviceBinding: { fetch: bindingFetch } as unknown as Fetcher,
      },
    );

    expect(bindingFetch).toHaveBeenCalledTimes(1);
    const [url, init] = bindingFetch.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://notify-hub.internal/api/v1/push/fx-monitor?wait=true");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("manual");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer nh_push_secret_token",
    );
    const parsed = JSON.parse(String(init.body));
    expect(parsed).toMatchObject({
      topic: "fx-monitor",
      topic_name: "银行结售汇监控",
      subtopic: "USD",
      title: SAMPLE_ALERT.title,
      body: SAMPLE_ALERT.body,
      level: "time_sensitive",
      url: "https://fx.example.com/",
    });
  });

  it("supports HTTP mode with base path normalization and surfaces downstream dispatch failures", async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          ok: true,
          dispatch: {
            total: 1,
            sent: 0,
            failed: 1,
            skipped: 0,
            results: [{ error: "bark timeout" }],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    await expect(
      sendNotifyHubNotification(
        {
          mode: "http",
          serverUrl: "https://notify.example.com/sub/",
          topic: "fx-monitor",
          level: "normal",
          waitForDispatch: true,
        },
        "nh_push_token",
        SAMPLE_ALERT,
        { fetchImpl: mockFetch as unknown as typeof fetch },
      ),
    ).rejects.toThrow(/bark timeout|下发失败/);

    const [url, init] = mockFetch.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://notify.example.com/sub/api/v1/push/fx-monitor?wait=true");
    expect(init.redirect).toBe("manual");
  });

  it("rejects 3xx redirect responses instead of following them", async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(null, {
        status: 302,
        headers: { Location: "https://other.example.com/steal" },
      });
    });

    await expect(
      sendNotifyHubNotification(
        {
          mode: "http",
          serverUrl: "https://notify.example.com",
          topic: "fx-monitor",
        },
        "nh_push_token",
        SAMPLE_ALERT,
        { fetchImpl: mockFetch as unknown as typeof fetch },
      ),
    ).rejects.toThrow(/redirect|重定向|302/i);
  });

  it("throws clear error when service_binding mode is selected without NOTIFY_HUB binding", async () => {
    await expect(
      sendNotifyHubNotification(
        {
          mode: "service_binding",
          topic: "fx-monitor",
        },
        "nh_push_token",
        SAMPLE_ALERT,
        {},
      ),
    ).rejects.toThrow(/NOTIFY_HUB/);
  });
});
