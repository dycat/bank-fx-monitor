import { describe, expect, it } from "vitest";
import type { FxRateQuote, MonitorRule } from "../src/shared/types";
import {
  evaluateRuleDecision,
  isWithinQuietHours,
} from "../src/worker/engine/evaluator";

const SAMPLE_QUOTE: FxRateQuote = {
  bank: "cib_global",
  currency: "USD",
  currencyName: "美元",
  unit: 100,
  spotBuy: 666.375,
  cashBuy: 663.575,
  spotSell: 667.645,
  cashSell: 667.575,
  middleRate: 667.01,
  publishedAt: "2027-01-01 10:30:00",
  fetchedAt: "2027-01-01T02:30:00.000Z",
};

function makeRule(overrides: Partial<MonitorRule> = {}): MonitorRule {
  return {
    id: "rule-1",
    name: "USD 购汇低于 668",
    bank: "cib_global",
    currency: "USD",
    rateField: "spot_sell",
    operator: "lte",
    threshold: 668,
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
    ...overrides,
  };
}

describe("Quiet hours evaluation", () => {
  it("handles overnight quiet windows in Asia/Shanghai timezone", () => {
    // 2027-01-01T15:30:00Z == 23:30 Asia/Shanghai (inside 23:00-07:00)
    expect(
      isWithinQuietHours(
        new Date("2027-01-01T15:30:00.000Z"),
        "23:00",
        "07:00",
        "Asia/Shanghai",
      ),
    ).toBe(true);

    // 2027-01-01T02:30:00Z == 10:30 Asia/Shanghai (outside 23:00-07:00)
    expect(
      isWithinQuietHours(
        new Date("2027-01-01T02:30:00.000Z"),
        "23:00",
        "07:00",
        "Asia/Shanghai",
      ),
    ).toBe(false);
  });

  it("handles same-day quiet windows and disabled windows", () => {
    // 2027-01-01T05:00:00Z == 13:00 Asia/Shanghai
    expect(
      isWithinQuietHours(
        new Date("2027-01-01T05:00:00.000Z"),
        "12:00",
        "14:00",
        "Asia/Shanghai",
      ),
    ).toBe(true);

    expect(
      isWithinQuietHours(
        new Date("2027-01-01T05:00:00.000Z"),
        null,
        null,
        "Asia/Shanghai",
      ),
    ).toBe(false);
  });
});

describe("Monitor rule evaluation engine", () => {
  it("evaluates gte, lte, pct_up, and pct_down conditions accurately", () => {
    const now = new Date("2027-01-01T02:30:00.000Z");

    const lteDecision = evaluateRuleDecision({
      rule: makeRule({ operator: "lte", threshold: 668 }),
      quote: SAMPLE_QUOTE,
      baselineValue: null,
      now,
    });
    expect(lteDecision.conditionMet).toBe(true);
    expect(lteDecision.shouldNotify).toBe(true);
    expect(lteDecision.actualValue).toBe(667.645);

    const gteDecision = evaluateRuleDecision({
      rule: makeRule({ rateField: "spot_buy", operator: "gte", threshold: 670 }),
      quote: SAMPLE_QUOTE,
      baselineValue: null,
      now,
    });
    expect(gteDecision.conditionMet).toBe(false);
    expect(gteDecision.shouldNotify).toBe(false);

    // pct_up: baseline 660 -> current 666.375 (+0.9659%) >= 0.5%
    const pctUpDecision = evaluateRuleDecision({
      rule: makeRule({
        rateField: "spot_buy",
        operator: "pct_up",
        threshold: 0.5,
      }),
      quote: SAMPLE_QUOTE,
      baselineValue: 660,
      now,
    });
    expect(pctUpDecision.conditionMet).toBe(true);
    expect(pctUpDecision.shouldNotify).toBe(true);

    // pct_down: baseline 675 -> current 667.645 (-1.0896%) >= 1.0% drop
    const pctDownDecision = evaluateRuleDecision({
      rule: makeRule({
        rateField: "spot_sell",
        operator: "pct_down",
        threshold: 1.0,
      }),
      quote: SAMPLE_QUOTE,
      baselineValue: 675,
      now,
    });
    expect(pctDownDecision.conditionMet).toBe(true);
    expect(pctDownDecision.shouldNotify).toBe(true);
  });

  it("enforces cooldown window in cooldown mode", () => {
    const now = new Date("2027-01-01T02:30:00.000Z");

    const blocked = evaluateRuleDecision({
      rule: makeRule({
        triggerMode: "cooldown",
        cooldownMinutes: 60,
        lastTriggeredAt: "2027-01-01T02:00:00.000Z",
      }),
      quote: SAMPLE_QUOTE,
      baselineValue: null,
      now,
    });
    expect(blocked.conditionMet).toBe(true);
    expect(blocked.shouldNotify).toBe(false);
    expect(blocked.skipReason).toBe("cooldown");

    const allowed = evaluateRuleDecision({
      rule: makeRule({
        triggerMode: "cooldown",
        cooldownMinutes: 60,
        lastTriggeredAt: "2027-01-01T01:20:00.000Z",
      }),
      quote: SAMPLE_QUOTE,
      baselineValue: null,
      now,
    });
    expect(allowed.shouldNotify).toBe(true);
  });

  it("only notifies on false->true transition in edge mode", () => {
    const now = new Date("2027-01-01T02:30:00.000Z");

    const alreadyMet = evaluateRuleDecision({
      rule: makeRule({
        triggerMode: "edge",
        lastConditionMet: true,
        lastTriggeredAt: "2026-12-31T00:00:00.000Z",
      }),
      quote: SAMPLE_QUOTE,
      baselineValue: null,
      now,
    });
    expect(alreadyMet.conditionMet).toBe(true);
    expect(alreadyMet.shouldNotify).toBe(false);
    expect(alreadyMet.skipReason).toBe("edge_already_met");

    const crossed = evaluateRuleDecision({
      rule: makeRule({
        triggerMode: "edge",
        lastConditionMet: false,
        lastTriggeredAt: "2026-12-31T00:00:00.000Z",
      }),
      quote: SAMPLE_QUOTE,
      baselineValue: null,
      now,
    });
    expect(crossed.shouldNotify).toBe(true);
  });

  it("marks alert as skipped_quiet during quiet hours", () => {
    const quietDecision = evaluateRuleDecision({
      rule: makeRule({
        quietStart: "23:00",
        quietEnd: "07:00",
        timezone: "Asia/Shanghai",
      }),
      quote: SAMPLE_QUOTE,
      baselineValue: null,
      now: new Date("2027-01-01T15:30:00.000Z"), // 23:30 Shanghai
    });
    expect(quietDecision.conditionMet).toBe(true);
    expect(quietDecision.shouldNotify).toBe(false);
    expect(quietDecision.skipReason).toBe("quiet_hours");
  });

  it("skips duplicate alert when dedupSamePrice is enabled and actualValue equals lastTriggeredValue", () => {
    const now = new Date("2027-01-01T05:00:00.000Z"); // well past cooldown

    const samePriceSkipped = evaluateRuleDecision({
      rule: makeRule({
        dedupSamePrice: true,
        lastTriggeredAt: "2027-01-01T02:00:00.000Z",
        lastTriggeredValue: 667.645,
      }),
      quote: SAMPLE_QUOTE,
      baselineValue: null,
      now,
    });
    expect(samePriceSkipped.conditionMet).toBe(true);
    expect(samePriceSkipped.shouldNotify).toBe(false);
    expect(samePriceSkipped.skipReason).toBe("same_price");

    // Price moved to a new value (667.20) -> should notify again
    const newPriceNotified = evaluateRuleDecision({
      rule: makeRule({
        dedupSamePrice: true,
        lastTriggeredAt: "2027-01-01T02:00:00.000Z",
        lastTriggeredValue: 667.645,
      }),
      quote: { ...SAMPLE_QUOTE, spotSell: 667.2 },
      baselineValue: null,
      now,
    });
    expect(newPriceNotified.conditionMet).toBe(true);
    expect(newPriceNotified.shouldNotify).toBe(true);

    // dedupSamePrice disabled -> allows re-notifying same price after cooldown
    const dedupOffAllowed = evaluateRuleDecision({
      rule: makeRule({
        dedupSamePrice: false,
        lastTriggeredAt: "2027-01-01T02:00:00.000Z",
        lastTriggeredValue: 667.645,
      }),
      quote: SAMPLE_QUOTE,
      baselineValue: null,
      now,
    });
    expect(dedupOffAllowed.conditionMet).toBe(true);
    expect(dedupOffAllowed.shouldNotify).toBe(true);
  });

  it("reports negative pctChange when breaking below prior 30-day low", () => {
    const now = new Date("2027-01-01T05:00:00.000Z");
    const breakout = evaluateRuleDecision({
      rule: makeRule({
        operator: "low_30d",
        threshold: 0.1,
        dedupSamePrice: true,
        lastTriggeredAt: "2027-01-01T02:00:00.000Z",
        lastTriggeredValue: 668.0,
      }),
      quote: SAMPLE_QUOTE, // spotSell = 667.645
      baselineValue: null,
      min30dValue: 668.0,
      sampleCount30d: 10,
      now,
    });
    expect(breakout.conditionMet).toBe(true);
    expect(breakout.shouldNotify).toBe(true);
    expect(breakout.pctChange).toBeLessThan(0);
    expect(breakout.pctChange).toBeCloseTo(-0.0531, 3);
  });
});
