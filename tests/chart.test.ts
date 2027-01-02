import { describe, expect, it } from "vitest";
import type { FxRateRecord, ReferenceRateRecord } from "../src/shared/types";
import { buildChartSeries, renderHistorySvg } from "../src/client/chart";

const HISTORY: FxRateRecord[] = [
  {
    id: 1,
    bank: "cib_global",
    currency: "USD",
    currencyName: "美元",
    unit: 100,
    spotBuy: 666.0,
    cashBuy: 663.0,
    spotSell: 667.4,
    cashSell: 667.4,
    middleRate: 666.7,
    publishedAt: "2027-01-01 10:00:00",
    fetchedAt: "2027-01-01T02:00:00.000Z", // 2027-01-01 10:00 CST
  },
  {
    id: 2,
    bank: "cib_global",
    currency: "USD",
    currencyName: "美元",
    unit: 100,
    spotBuy: 666.4,
    cashBuy: 663.6,
    spotSell: 667.6,
    cashSell: 667.6,
    middleRate: 667.0,
    publishedAt: "2027-01-02 10:00:00",
    fetchedAt: "2027-01-02T02:00:00.000Z", // 2027-01-02 10:00 CST (weekend carry-forward)
  },
];

const REFS: ReferenceRateRecord[] = [
  {
    source: "boc_conversion",
    currency: "USD",
    unit: 100,
    rate: 669.5,
    rateDate: "2026-12-31",
    publishedAt: "2026-12-31 09:30",
    fetchedAt: "2026-12-31T01:30:00.000Z",
  },
  {
    source: "cfets_parity",
    currency: "USD",
    unit: 100,
    rate: 669.88,
    rateDate: "2027-01-01",
    publishedAt: "2027-01-01 09:15",
    fetchedAt: "2027-01-01T01:20:00.000Z",
  },
];

describe("Chart v2 data alignment and rendering", () => {
  it("aligns CFETS parity step-line across days and computes spread bps and parity deviation", () => {
    const pts = buildChartSeries({
      history: HISTORY,
      referenceHistory: REFS,
      unitDivisor: 1,
    });

    expect(pts).toHaveLength(2);
    // Day 1 & Day 2 both resolve to cfets_parity 669.88 (carried forward on weekend)
    expect(pts[0].parity).toBeCloseTo(669.88, 2);
    expect(pts[0].paritySource).toBe("cfets_parity");
    expect(pts[1].parity).toBeCloseTo(669.88, 2);
    // Spread bps: (667.4 - 666.0) / 666.7 * 10000 ≈ 21.00 bp
    expect(pts[0].spreadBps).toBeCloseTo(21.0, 0);
    // Sell deviation vs parity: (667.4 - 669.88) / 669.88 * 100 ≈ -0.3702%
    expect(pts[0].sellVsParityPct).toBeCloseTo(-0.3702, 2);
    expect(pts[0].buyVsParityPct).toBeLessThan(pts[0].sellVsParityPct!);
  });

  it("falls back to boc_conversion when cfets_parity is absent for a date", () => {
    const pts = buildChartSeries({
      history: [
        {
          ...HISTORY[0],
          fetchedAt: "2026-12-31T04:00:00.000Z", // 2026-12-31 CST (only boc_conversion exists)
        },
      ],
      referenceHistory: REFS,
      unitDivisor: 100,
    });

    expect(pts[0].paritySource).toBe("boc_conversion");
    expect(pts[0].parity).toBeCloseTo(6.695, 3);
  });

  it("renders rates, spread, and parity_dev SVG modes with readout and crosshair hooks", () => {
    const ratesHtml = renderHistorySvg({
      history: HISTORY,
      referenceHistory: REFS,
      rules: [],
      min30dSell: 667.4,
      mode: "rates",
      unitDivisor: 1,
      decimals: 3,
    });
    expect(ratesHtml).toContain("chart-svg");
    expect(ratesHtml).toContain("chart-readout");
    expect(ratesHtml).toContain("chart-crosshair");
    expect(ratesHtml).toContain("央行中间价");

    const spreadHtml = renderHistorySvg({
      history: HISTORY,
      referenceHistory: REFS,
      rules: [],
      min30dSell: 667.4,
      mode: "spread",
      unitDivisor: 1,
      decimals: 3,
    });
    expect(spreadHtml).toContain("点差 (bp)");

    const parityHtml = renderHistorySvg({
      history: HISTORY,
      referenceHistory: REFS,
      rules: [],
      min30dSell: 667.4,
      mode: "parity_dev",
      unitDivisor: 1,
      decimals: 3,
    });
    expect(parityHtml).toContain("相对中间价");
    expect(parityHtml).toContain("0.00%");
  });
});
