import { describe, expect, it } from "vitest";
import {
  shouldRunDailyPrune,
  verifyCronRequest,
} from "../src/worker/lib/cronAuth";

describe("Cron sync endpoint authentication", () => {
  const secret = "cron-secret-value-at-least-32-chars-long";

  it("fails closed when CRON_SECRET is not configured", async () => {
    const req = new Request("https://fx.example.com/api/cron/sync", {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}` },
    });
    const res = await verifyCronRequest(req, undefined);
    expect(res).toEqual({ configured: false, authorized: false });
  });

  it("accepts matching Bearer token or X-Cron-Secret header", async () => {
    const bearerReq = new Request("https://fx.example.com/api/cron/sync", {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}` },
    });
    expect(await verifyCronRequest(bearerReq, secret)).toEqual({
      configured: true,
      authorized: true,
    });

    const headerReq = new Request("https://fx.example.com/api/cron/sync", {
      method: "POST",
      headers: { "X-Cron-Secret": secret },
    });
    expect(await verifyCronRequest(headerReq, secret)).toEqual({
      configured: true,
      authorized: true,
    });
  });

  it("rejects missing or invalid tokens", async () => {
    const missing = new Request("https://fx.example.com/api/cron/sync", {
      method: "POST",
    });
    expect(await verifyCronRequest(missing, secret)).toEqual({
      configured: true,
      authorized: false,
    });

    const wrong = new Request("https://fx.example.com/api/cron/sync", {
      method: "POST",
      headers: { Authorization: "Bearer wrong-token" },
    });
    expect(await verifyCronRequest(wrong, secret)).toEqual({
      configured: true,
      authorized: false,
    });
  });
});

describe("Daily retention prune window", () => {
  it("triggers daily prune during UTC 03:00-03:09 or when forced", () => {
    expect(shouldRunDailyPrune(new Date("2027-01-01T03:00:00Z"), false)).toBe(true);
    expect(shouldRunDailyPrune(new Date("2027-01-01T03:05:00Z"), false)).toBe(true);
    expect(shouldRunDailyPrune(new Date("2027-01-01T03:15:00Z"), false)).toBe(false);
    expect(shouldRunDailyPrune(new Date("2027-01-01T12:00:00Z"), false)).toBe(false);
    expect(shouldRunDailyPrune(new Date("2027-01-01T12:00:00Z"), true)).toBe(true);
  });
});
