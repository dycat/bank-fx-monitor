import { describe, expect, it } from "vitest";
import type { FxRateQuote, MonitorRule, Rate30DayStats } from "../src/shared/types";
import {
  calculateSpreadMetrics,
  compareBankSpreads,
  compareChannelExecutions,
  compute30DayLowStatus,
  computeCompositeMarketMid,
  computeSpreadHistoryStats,
  selectParityReference,
} from "../src/shared/analytics";
import { get30DayStats } from "../src/worker/db/repository";
import {
  evaluateRuleDecision,
  parseRuleThreshold,
} from "../src/worker/engine/evaluator";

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

  it("normalizes ranking across differing quote units by spreadPct", () => {
    // Bank A quotes per 1 unit: buy=6.66, sell=6.69 (spread=0.03, spreadPct=0.4494%)
    // Bank B quotes per 100 units: buy=666, sell=668 (spread=2.0, spreadPct=0.2999%)
    const qUnit1: FxRateQuote = {
      ...BOC_USD,
      unit: 1,
      spotBuy: 6.66,
      spotSell: 6.69,
    };
    const qUnit100: FxRateQuote = {
      ...CIB_USD,
      unit: 100,
      spotBuy: 666,
      spotSell: 668,
    };
    const comparison = compareBankSpreads([qUnit1, qUnit100]);
    expect(comparison[0].bank).toBe("cib");
    expect(comparison[0].isLowestSpread).toBe(true);
  });
});

describe("v2 middle-rate benchmarking & directional spread execution analysis", () => {
  it("computes composite real-time market mid deduplicated by underlying provider", () => {
    // BOC mid=666.83, CIB & CIB_GLOBAL share underlying CIB mid=667.01 -> deduplicated average = 666.92
    const mid = computeCompositeMarketMid([BOC_USD, CIB_USD, CIB_GLOBAL_USD]);
    expect(mid).toBeCloseTo(666.92, 2);

    // 2 base banks -> identical result (666.83 + 667.01) / 2 = 666.92
    const mid2 = computeCompositeMarketMid([BOC_USD, CIB_USD]);
    expect(mid2).toBeCloseTo(666.92, 2);
  });

  it("prefers cfets_parity over boc_conversion fallback", () => {
    const picked = selectParityReference("USD", [
      {
        source: "boc_conversion",
        currency: "USD",
        unit: 100,
        rate: 669.88,
        rateDate: "2027-01-02",
        publishedAt: "2027-01-02 05:30:00",
        fetchedAt: "2027-01-02T00:00:00.000Z",
      },
      {
        source: "cfets_parity",
        currency: "USD",
        unit: 100,
        rate: 669.95,
        rateDate: "2027-01-02",
        publishedAt: "2027-01-02 09:15",
        fetchedAt: "2027-01-02T01:20:00.000Z",
      },
    ]);
    expect(picked?.source).toBe("cfets_parity");
    expect(picked?.rate).toBe(669.95);

    const fallback = selectParityReference("USD", [
      {
        source: "boc_conversion",
        currency: "USD",
        unit: 100,
        rate: 669.88,
        rateDate: "2027-01-02",
        publishedAt: "2027-01-02 05:30:00",
        fetchedAt: "2027-01-02T00:00:00.000Z",
      },
    ]);
    expect(fallback?.source).toBe("boc_conversion");
  });

  it("computes directional markup vs marketMid, signed deviation vs parity, quote skew, cash penalty, and synthetic spread", () => {
    const parityRef = {
      source: "cfets_parity" as const,
      currency: "USD",
      unit: 100,
      rate: 669.88,
      rateDate: "2027-01-02",
      publishedAt: "2027-01-02 09:15",
      fetchedAt: "2027-01-02T01:20:00.000Z",
    };

    const resBuyFx = compareChannelExecutions({
      quotes: [BOC_USD, CIB_USD, CIB_GLOBAL_USD],
      direction: "buy_fx",
      instrument: "spot",
      foreignAmount: 10_000,
      parityRef,
    });

    expect(resBuyFx.marketMid).toBeCloseTo(666.92, 2);
    expect(resBuyFx.parityRef?.rate).toBe(669.88);
    // Best buy_fx (lowest spotSell) is CIB Global (667.645), then BOC (668.23), then CIB (668.28)
    expect(resBuyFx.rows[0].bank).toBe("cib_global");
    expect(resBuyFx.rows[0].isBestExecution).toBe(true);
    expect(resBuyFx.rows[0].rmbAmount).toBe(66764.5);
    // Savings vs worst (CIB 66828.00) = 63.50 RMB
    expect(resBuyFx.rows[0].savingsVsWorstRmb).toBe(63.5);
    // Parity deviation is negative (trading BELOW official parity 669.88 -> discount!)
    expect(resBuyFx.rows[0].deviationVsParityPct).toBeLessThan(0);
    expect(resBuyFx.rows[0].diffVsParityRmb).toBeCloseTo(-223.5, 1);

    // BOC bankMid (666.83) < marketMid (666.92) -> negative skew; CIB bankMid (667.01) > marketMid -> positive skew
    const bocRow = resBuyFx.rows.find((r) => r.bank === "boc")!;
    expect(bocRow.quoteSkewBps).toBeLessThan(0);
    expect(bocRow.cashBuyPenaltyPct).toBe(0);

    // CIB cash buy penalty: (665.74 - 660.14) / 665.74 * 100 ≈ 0.8412%
    const cibRow = resBuyFx.rows.find((r) => r.bank === "cib")!;
    expect(cibRow.quoteSkewBps).toBeGreaterThan(0);
    expect(cibRow.cashBuyPenaltyPct).toBeCloseTo(0.8412, 3);

    // Cross-bank synthetic spread: min(spotSell)=667.645 - max(spotBuy)=666.375 = 1.27
    expect(resBuyFx.syntheticSpreadBps).toBeCloseTo((1.27 / 666.92) * 10000, 1);

    // Now check sell_fx with cash instrument: BOC (665.43) beats CIB Global (663.575) and CIB (660.14)!
    const resCashSell = compareChannelExecutions({
      quotes: [BOC_USD, CIB_USD, CIB_GLOBAL_USD],
      direction: "sell_fx",
      instrument: "cash",
      foreignAmount: 10_000,
      parityRef,
    });
    expect(resCashSell.rows[0].bank).toBe("boc");
    expect(resCashSell.rows[0].rmbAmount).toBe(66543);
    expect(resCashSell.rows[0].savingsVsWorstRmb).toBe(529);
  });

  it("computes 30d spread percentile, Z-score, wide/narrow regime, and Beijing weekday vs weekend averages", () => {
    // 7 weekday samples ~ 20 bps + 2 weekend outlier samples ~ 45 bps
    const samples = [
      // 2027-01-04 is Monday in Beijing (UTC+8)
      { bank: "boc" as const, currency: "USD", unit: 100, spotBuy: 699.3, spotSell: 700.7, fetchedAt: "2027-01-04T02:00:00Z" }, // 20 bps
      { bank: "boc" as const, currency: "USD", unit: 100, spotBuy: 699.35, spotSell: 700.65, fetchedAt: "2027-01-04T04:00:00Z" }, // 18.57 bps
      { bank: "boc" as const, currency: "USD", unit: 100, spotBuy: 699.25, spotSell: 700.75, fetchedAt: "2027-01-05T03:00:00Z" }, // 21.43 bps
      { bank: "boc" as const, currency: "USD", unit: 100, spotBuy: 699.3, spotSell: 700.7, fetchedAt: "2027-01-05T05:00:00Z" }, // 20 bps
      { bank: "boc" as const, currency: "USD", unit: 100, spotBuy: 699.3, spotSell: 700.7, fetchedAt: "2027-01-06T03:00:00Z" }, // 20 bps
      { bank: "boc" as const, currency: "USD", unit: 100, spotBuy: 699.28, spotSell: 700.72, fetchedAt: "2027-01-07T03:00:00Z" }, // 20.57 bps
      { bank: "boc" as const, currency: "USD", unit: 100, spotBuy: 699.32, spotSell: 700.68, fetchedAt: "2027-01-08T03:00:00Z" }, // 19.43 bps
      // 2027-01-02 is Saturday in Beijing (UTC+8)
      { bank: "boc" as const, currency: "USD", unit: 100, spotBuy: 698.4, spotSell: 701.6, fetchedAt: "2027-01-02T04:00:00Z" }, // 45.71 bps
      { bank: "boc" as const, currency: "USD", unit: 100, spotBuy: 698.5, spotSell: 701.5, fetchedAt: "2027-01-03T04:00:00Z" }, // 42.86 bps
    ];

    const statsList = computeSpreadHistoryStats(samples);
    expect(statsList).toHaveLength(1);
    const st = statsList[0];
    expect(st.sampleCount).toBe(9);
    expect(st.weekdaySamples).toBe(7);
    expect(st.weekendSamples).toBe(2);
    expect(st.weekdayAvgSpreadBps!).toBeCloseTo(20, 0);
    expect(st.weekendAvgSpreadBps!).toBeGreaterThan(40);
    expect(st.p50SpreadBps!).toBeCloseTo(20, 0);
    expect(st.p85SpreadBps).toBeGreaterThan(35);

    // Normal weekday quote (~20 bps) stays near P50 despite weekend outlier spike at 45.7 bps
    const weekdayCheck = compareChannelExecutions({
      quotes: [{ ...BOC_USD, spotBuy: 699.3, spotSell: 700.7 }],
      direction: "buy_fx",
      instrument: "spot",
      foreignAmount: 10_000,
      spreadStatsMap: new Map([["boc:USD", st]]),
    });
    expect(weekdayCheck.rows[0].spreadRegime.regime).toBe("normal");
    expect(weekdayCheck.rows[0].spreadRegime.percentileRank!).toBeGreaterThanOrEqual(45);
    expect(weekdayCheck.rows[0].spreadRegime.percentileRank!).toBeLessThanOrEqual(55);

    const wideCheck = compareChannelExecutions({
      quotes: [{ ...BOC_USD, spotBuy: 698.3, spotSell: 701.7 }], // ~48.57 bps
      direction: "buy_fx",
      instrument: "spot",
      foreignAmount: 10_000,
      spreadStatsMap: new Map([["boc:USD", st]]),
    });
    expect(wideCheck.rows[0].spreadRegime.regime).toBe("wide");
    expect(wideCheck.rows[0].spreadRegime.zScore!).toBeGreaterThan(1.5);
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

  it("uses spotSellCount instead of total row count when available", () => {
    const sparseStats: Rate30DayStats = {
      bank: "boc",
      currency: "USD",
      minSpotSell: 668.23,
      maxSpotSell: 668.23,
      minSpotBuy: 665.43,
      maxSpotBuy: 665.43,
      minCashSell: 668.23,
      minCashBuy: 665.43,
      minMiddleRate: 669.88,
      sampleCount: 10,
      spotSellCount: 1,
      firstFetchedAt: "2026-12-10T00:00:00.000Z",
    };

    const status = compute30DayLowStatus(668.23, sparseStats);
    expect(status.hasEnoughHistory).toBe(false);
    expect(status.isAt30dLow).toBe(false);
    expect(status.sampleCount).toBe(1);
  });

  it("queries and maps per-field non-null counts in get30DayStats", async () => {
    let capturedSql = "";
    const mockDb = {
      prepare(sql: string) {
        capturedSql = sql;
        return {
          bind() {
            return {
              async all() {
                return {
                  results: [
                    {
                      bank: "boc",
                      currency: "USD",
                      min_spot_sell: 668.0,
                      max_spot_sell: 670.0,
                      min_spot_buy: 665.0,
                      max_spot_buy: 667.0,
                      min_cash_sell: 668.0,
                      min_cash_buy: 660.0,
                      min_middle_rate: 669.0,
                      sample_count: 5,
                      spot_sell_count: 1,
                      spot_buy_count: 5,
                      cash_sell_count: 4,
                      cash_buy_count: 2,
                      middle_rate_count: 0,
                      first_fetched_at: "2026-12-15T00:00:00.000Z",
                    },
                  ],
                };
              },
            };
          },
        };
      },
    } as unknown as D1Database;

    const stats = await get30DayStats(mockDb, new Date("2027-01-01T00:00:00.000Z"));
    expect(capturedSql).toContain("COUNT(spot_sell)");
    expect(capturedSql).toContain("COUNT(spot_buy)");
    expect(capturedSql).toContain("COUNT(cash_sell)");
    expect(capturedSql).toContain("COUNT(cash_buy)");
    expect(capturedSql).toContain("COUNT(middle_rate)");
    expect(stats[0].spotSellCount).toBe(1);
    expect(stats[0].spotBuyCount).toBe(5);
    expect(stats[0].cashSellCount).toBe(4);
    expect(stats[0].cashBuyCount).toBe(2);
    expect(stats[0].middleRateCount).toBe(0);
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

  it("rejects empty, null, undefined, and boolean thresholds for low_30d", () => {
    expect(() => parseRuleThreshold("low_30d", "")).toThrow();
    expect(() => parseRuleThreshold("low_30d", "   ")).toThrow();
    expect(() => parseRuleThreshold("low_30d", null)).toThrow();
    expect(() => parseRuleThreshold("low_30d", undefined)).toThrow();
    expect(() => parseRuleThreshold("low_30d", false)).toThrow();
    expect(() => parseRuleThreshold("low_30d", true)).toThrow();
    expect(() => parseRuleThreshold("low_30d", -0.1)).toThrow();
    expect(() => parseRuleThreshold("low_30d", 10.1)).toThrow();
    expect(parseRuleThreshold("low_30d", 0)).toBe(0);
    expect(parseRuleThreshold("low_30d", "0.2")).toBe(0.2);
    expect(parseRuleThreshold("lte", 6.95)).toBe(6.95);
    expect(() => parseRuleThreshold("lte", 0)).toThrow();
  });
});
