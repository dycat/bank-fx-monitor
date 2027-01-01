import { describe, expect, it } from "vitest";
import type { FxRateQuote, MonitorRule, Rate30DayStats } from "../src/shared/types";
import {
  calculateSpreadMetrics,
  compareBankSpreads,
  compute30DayLowStatus,
} from "../src/shared/analytics";
import { evaluateRuleDecision } from "../src/worker/engine/evaluator";

const BOC_USD: FxRateQuote = {
  bank: "boc",
  currency: "USD",
  currencyName: "美元",
  unit: 100,
  spotBuy: 665.43,
  cashBuy: 665.43,
  spotSell: 668.23,
  cashSell: 668.23,
  middleRate: 669.88,
  publishedAt: "2027-01-01 10:30:00",
  fetchedAt: "2027-01-01T08:00:00.000Z",
};

const CIB_USD: FxRateQuote = {
  bank: "cib",
  currency: "USD",
  currencyName: "美元",
  unit: 100,
  spotBuy: 665.74,
  cashBuy: 660.14,
  spotSell: 668.28,
  cashSell: 668.14,
  middleRate: 667.01,
  publishedAt: "2027-01-01 16:33:30",
  fetchedAt: "2027-01-01T08:34:00.000Z",
};

const CIB_GLOBAL_USD: FxRateQuote = {
  bank: "cib_global",
  currency: "USD",
  currencyName: "美元",
  unit: 100,
  spotBuy: 666.375,
  cashBuy: 663.575,
  spotSell: 667.645,
  cashSell: 667.575,
  middleRate: 667.01,
  publishedAt: "2027-01-01 16:33:30",
  fetchedAt: "2027-01-01T08:34:00.000Z",
};

describe("FX spread calculation and multi-bank comparison", () => {
  it("computes bid-ask spread, bps, percentage, and 10k implicit costs accurately", () => {
    const metrics = calculateSpreadMetrics(BOC_USD);
    expect(metrics).not.toBeNull();
    // 668.23 - 665.43 = 2.80 per 100 USD
    expect(metrics!.bidAskSpread).toBe(2.8);
    expect(metrics!.midRate).toBe(666.83);
    // 2.80 / 666.83 * 100 = 0.4199% (~41.99 bps)
    expect(metrics!.spreadPct).toBeCloseTo(0.4199, 3);
    expect(metrics!.spreadBps).toBeCloseTo(41.99, 1);
    // One-way spread cost per 10,000 USD = (2.80 / 2 / 100) * 10000 = 140.00 CNY
    expect(metrics!.oneWayCostPer10k).toBe(140);
    // Round-trip cost per 10,000 USD = (2.80 / 100) * 10000 = 280.00 CNY
    expect(metrics!.roundTripCostPer10k).toBe(280);
  });

  it("returns null when either spotBuy or spotSell is missing", () => {
    expect(
      calculateSpreadMetrics({ ...BOC_USD, spotBuy: null }),
    ).toBeNull();
  });

  it("ranks banks by lowest spread and calculates savings vs widest spread bank", () => {
    const comparison = compareBankSpreads([BOC_USD, CIB_USD, CIB_GLOBAL_USD]);
    expect(comparison).toHaveLength(3);

    // Lowest spread is CIB Global Life (1.27), widest is BOC (2.80)
    expect(comparison[0].bank).toBe("cib_global");
    expect(comparison[0].isLowestSpread).toBe(true);
    expect(comparison[0].metrics.bidAskSpread).toBe(1.27);
    expect(comparison[0].oneWaySavingsVsWorstPer10k).toBe(76.5);
    expect(comparison[0].roundTripSavingsVsWorstPer10k).toBe(153);

    expect(comparison[2].bank).toBe("boc");
    expect(comparison[2].isLowestSpread).toBe(false);
    expect(comparison[2].oneWaySavingsVsWorstPer10k).toBe(0);
  });
});

describe("30-day low proximity status", () => {
  it("flags at-30d-low and near-30d-low only when sampleCount >= 2", () => {
    const statsMulti: Rate30DayStats = {
      bank: "cib_global",
      currency: "USD",
      minSpotSell: 667.645,
      maxSpotSell: 675.0,
      minSpotBuy: 666.0,
      maxSpotBuy: 673.0,
      minCashSell: 667.5,
      minCashBuy: 663.5,
      minMiddleRate: 667.0,
      sampleCount: 12,
      firstFetchedAt: "2026-12-10T00:00:00.000Z",
    };

    const atLow = compute30DayLowStatus(667.645, statsMulti);
    expect(atLow.hasEnoughHistory).toBe(true);
    expect(atLow.isAt30dLow).toBe(true);
    expect(atLow.isNear30dLow).toBe(true);
    expect(atLow.pctAboveLow).toBe(0);
    expect(atLow.rangePositionPct).toBe(0);

    const nearLow = compute30DayLowStatus(668.5, statsMulti);
    expect(nearLow.isAt30dLow).toBe(false);
    expect(nearLow.isNear30dLow).toBe(true); // +0.128% <= 0.2%
    expect(nearLow.rangePositionPct).toBeGreaterThan(0);
    expect(nearLow.rangePositionPct).toBeLessThan(20);

    // Single sample should NOT fire a false 30d low alarm
    const singleSample = compute30DayLowStatus(667.645, {
      ...statsMulti,
      sampleCount: 1,
    });
    expect(singleSample.hasEnoughHistory).toBe(false);
    expect(singleSample.isAt30dLow).toBe(false);
    expect(singleSample.isNear30dLow).toBe(false);
  });
});

describe("Rule engine low_30d operator", () => {
  const baseRule: MonitorRule = {
    id: "r-low30",
    name: "USD 触及 30 天购汇低点",
    bank: "cib_global",
    currency: "USD",
    rateField: "spot_sell",
    operator: "low_30d",
    threshold: 0.1, // within 0.1% of 30d low
    triggerMode: "cooldown",
    cooldownMinutes: 60,
    quietStart: null,
    quietEnd: null,
    timezone: "Asia/Shanghai",
    channelIds: ["ch-1"],
    enabled: true,
    lastTriggeredAt: null,
    lastConditionMet: false,
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
  };

  it("triggers when current rate is at or within threshold% of 30-day min (with >= 2 samples)", () => {
    const decision = evaluateRuleDecision({
      rule: baseRule,
      quote: CIB_GLOBAL_USD,
      baselineValue: null,
      min30dValue: 667.5,
      sampleCount30d: 8,
      now: new Date("2027-01-01T08:35:00.000Z"),
    });
    expect(decision.conditionMet).toBe(true);
    expect(decision.shouldNotify).toBe(true);
  });

  it("does not trigger when rate is above tolerance or when 30d history has fewer than 2 samples", () => {
    const aboveTol = evaluateRuleDecision({
      rule: baseRule,
      quote: CIB_GLOBAL_USD,
      baselineValue: null,
      min30dValue: 660.0,
      sampleCount30d: 8,
      now: new Date("2027-01-01T08:35:00.000Z"),
    });
    expect(aboveTol.conditionMet).toBe(false);
    expect(aboveTol.shouldNotify).toBe(false);

    const tooFewSamples = evaluateRuleDecision({
      rule: baseRule,
      quote: CIB_GLOBAL_USD,
      baselineValue: null,
      min30dValue: 667.645,
      sampleCount30d: 1,
      now: new Date("2027-01-01T08:35:00.000Z"),
    });
    expect(tooFewSamples.conditionMet).toBe(false);
    expect(tooFewSamples.skipReason).toBe("missing_baseline");
  });
});
