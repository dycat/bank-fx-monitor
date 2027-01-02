import { describe, expect, it } from "vitest";
import {
  extractBocConversionReferences,
  parseCfetsCcprJson,
} from "../src/worker/adapters/cfets";
import type { FxRateQuote } from "../src/shared/types";

describe("CFETS CCPR central parity parser", () => {
  it("parses direct (USD/CNY), scaled (100JPY/CNY), and inverted (CNY/THB) pairs normalized to unit=100", () => {
    const payload = {
      data: { lastDate: "2027-01-02 09:15" },
      records: [
        { vrtEName: "USD/CNY", price: "6.6988" },
        { vrtEName: "EUR/CNY", price: "7.0849" },
        { vrtEName: "100JPY/CNY", price: "4.1170" },
        { vrtEName: "CNY/THB", price: "4.8543" },
        { vrtEName: "CNY/KRW", price: "200.00" },
        { vrtEName: "INVALID", price: "1.23" },
        { vrtEName: "HKD/CNY", price: "0" },
      ],
    };

    const refs = parseCfetsCcprJson(payload, "2027-01-02T01:20:00.000Z");
    const map = new Map(refs.map((r) => [r.currency, r]));

    expect(refs).toHaveLength(5);

    expect(map.get("USD")).toMatchObject({
      source: "cfets_parity",
      currency: "USD",
      unit: 100,
      rate: 669.88,
      rateDate: "2027-01-02",
      publishedAt: "2027-01-02 09:15",
    });

    expect(map.get("EUR")?.rate).toBe(708.49);
    // 100JPY/CNY = 4.1170 -> per 100 JPY = 4.1170
    expect(map.get("JPY")?.rate).toBe(4.117);
    // CNY/THB = 4.8543 -> 100 THB in CNY = 100 / 4.8543 = 20.6003
    expect(map.get("THB")?.rate).toBeCloseTo(20.6003, 3);
    // CNY/KRW = 200 -> 100 KRW in CNY = 100 / 200 = 0.5
    expect(map.get("KRW")?.rate).toBe(0.5);
  });

  it("throws when CFETS payload has no valid records", () => {
    expect(() =>
      parseCfetsCcprJson({ records: [] }, "2027-01-02T01:20:00.000Z"),
    ).toThrow(/No valid CFETS/i);
  });

  it("extracts boc_conversion fallback references from BOC quotes", () => {
    const bocQuotes: FxRateQuote[] = [
      {
        bank: "boc",
        currency: "USD",
        currencyName: "美元",
        unit: 100,
        spotBuy: 665.43,
        cashBuy: 665.43,
        spotSell: 668.23,
        cashSell: 668.23,
        middleRate: 669.88,
        publishedAt: "2027-01-02 05:30:00",
        fetchedAt: "2027-01-01T22:38:01.713Z",
      },
      {
        bank: "boc",
        currency: "TWD",
        currencyName: "新台币",
        unit: 100,
        spotBuy: null,
        cashBuy: 20.5,
        spotSell: null,
        cashSell: 21.8,
        middleRate: null,
        publishedAt: "2027-01-02 05:30:00",
        fetchedAt: "2027-01-01T22:38:01.713Z",
      },
    ];

    const refs = extractBocConversionReferences(bocQuotes);
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({
      source: "boc_conversion",
      currency: "USD",
      unit: 100,
      rate: 669.88,
      rateDate: "2027-01-02",
    });
  });
});
