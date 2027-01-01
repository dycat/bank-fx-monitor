import { describe, expect, it } from "vitest";
import { parseBocHtml } from "../src/worker/adapters/boc";
import { parseCibJson, parseCibPublishedAt } from "../src/worker/adapters/cib";
import { deriveCibGlobalLifeRates } from "../src/worker/adapters/cibGlobal";
import { isAnomalousRateJump } from "../src/worker/adapters/validation";

const BOC_SAMPLE_HTML = `
<table>
  <thead>
    <tr>
      <th>Currency Name</th>
      <th>Buying Rate</th>
      <th>Cash Buying Rate</th>
      <th>Selling Rate</th>
      <th>Cash Selling Rate</th>
      <th>Middle Rate</th>
      <th>Pub Time</th>
    </tr>
  </thead>
  <tr align="center" data-currency='美元'>
    <td bgcolor="#FFFFFF">USD</td>
    <td bgcolor="#FFFFFF">665.43</td>
    <td bgcolor="#FFFFFF">665.43</td>
    <td bgcolor="#FFFFFF">668.23</td>
    <td bgcolor="#FFFFFF">668.23</td>
    <td bgcolor="#FFFFFF">669.88</td>
    <td bgcolor="#FFFFFF">2027/01/01 10:30:00&nbsp;</td>
  </tr>
  <tr align="center" data-currency='日元'>
    <td bgcolor="#FFFFFF">JPY</td>
    <td bgcolor="#FFFFFF">4.0733</td>
    <td bgcolor="#FFFFFF">4.0733</td>
    <td bgcolor="#FFFFFF">4.1047</td>
    <td bgcolor="#FFFFFF">4.1047</td>
    <td bgcolor="#FFFFFF">4.117</td>
    <td bgcolor="#FFFFFF">2027/01/01 10:30:00&nbsp;</td>
  </tr>
  <tr align="center" data-currency='新台币'>
    <td bgcolor="#FFFFFF">TWD</td>
    <td bgcolor="#FFFFFF"></td>
    <td bgcolor="#FFFFFF">19.3</td>
    <td bgcolor="#FFFFFF"></td>
    <td bgcolor="#FFFFFF">21.14</td>
    <td bgcolor="#FFFFFF">20.12</td>
    <td bgcolor="#FFFFFF">2027/01/01 10:30:00&nbsp;</td>
  </tr>
</table>
`;

const CIB_SAMPLE_JSON = {
  page: "1",
  records: "3",
  total: "1",
  rows: [
    {
      id: "0",
      cell: ["美元", "USD", "100.00", "665.74", "668.28", "660.14", "668.14"],
    },
    {
      id: "1",
      cell: ["日元", "JPY", "100.00", "4.08", "4.11", "3.95", "4.11"],
    },
    {
      id: "2",
      cell: ["韩元", "KRW", "100.00", "0.50", "0.50", "0.48", "0.50"],
    },
  ],
};

describe("BOC FX adapter parser", () => {
  it("parses BOC HTML table rows with ISO codes, Chinese names, and empty spot cells", () => {
    const fetchedAt = "2027-01-01T08:00:00.000Z";
    const quotes = parseBocHtml(BOC_SAMPLE_HTML, fetchedAt);

    expect(quotes).toHaveLength(3);

    expect(quotes[0]).toEqual({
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
      fetchedAt,
    });

    expect(quotes[2]).toMatchObject({
      bank: "boc",
      currency: "TWD",
      currencyName: "新台币",
      spotBuy: null,
      cashBuy: 19.3,
      spotSell: null,
      cashSell: 21.14,
      middleRate: 20.12,
    });
  });

  it("throws when HTML contains no valid rate rows", () => {
    expect(() =>
      parseBocHtml("<html><body>No table</body></html>", "2027-01-01T08:00:00.000Z"),
    ).toThrow(/No valid BOC FX rows/);
  });
});

describe("CIB FX adapter parser", () => {
  it("extracts published timestamp from CIB landing HTML", () => {
    const html = `<div class="labe_text">日期： 2027年01月01日 星期五 15:53:26</div>`;
    expect(parseCibPublishedAt(html)).toBe("2027-01-01 15:53:26");
  });

  it("parses CIB jqGrid JSON payload and derives middle rate from spot buy/sell", () => {
    const fetchedAt = "2027-01-01T08:00:00.000Z";
    const quotes = parseCibJson(CIB_SAMPLE_JSON, "2027-01-01 15:53:26", fetchedAt);

    expect(quotes).toHaveLength(3);
    expect(quotes[0]).toEqual({
      bank: "cib",
      currency: "USD",
      currencyName: "美元",
      unit: 100,
      spotBuy: 665.74,
      cashBuy: 660.14,
      spotSell: 668.28,
      cashSell: 668.14,
      middleRate: 667.01,
      publishedAt: "2027-01-01 15:53:26",
      fetchedAt,
    });
  });

  it("throws on malformed or empty CIB JSON payload", () => {
    expect(() =>
      parseCibJson({ rows: [] }, "2027-01-01 15:53:26", "2027-01-01T08:00:00.000Z"),
    ).toThrow(/No valid CIB FX rows/);
  });
});

describe("CIB Global Life (兴业寰宇人生卡) 50% spread discount calculator", () => {
  it("applies 50% spread discount relative to CIB middle rate for both spot and cash", () => {
    const fetchedAt = "2027-01-01T08:00:00.000Z";
    const cibQuotes = parseCibJson(CIB_SAMPLE_JSON, "2027-01-01 15:53:26", fetchedAt);
    const globalQuotes = deriveCibGlobalLifeRates(cibQuotes);

    expect(globalQuotes).toHaveLength(3);

    // USD: spotBuy 665.74, spotSell 668.28 => middle 667.01
    // spotBuyGlobal  = 667.01 - 0.5 * (667.01 - 665.74) = 666.375
    // spotSellGlobal = 667.01 + 0.5 * (668.28 - 667.01) = 667.645
    // cashBuyGlobal  = 667.01 - 0.5 * (667.01 - 660.14) = 663.575
    // cashSellGlobal = 667.01 + 0.5 * (668.14 - 667.01) = 667.575
    expect(globalQuotes[0]).toEqual({
      bank: "cib_global",
      currency: "USD",
      currencyName: "美元",
      unit: 100,
      spotBuy: 666.375,
      cashBuy: 663.575,
      spotSell: 667.645,
      cashSell: 667.575,
      middleRate: 667.01,
      publishedAt: "2027-01-01 15:53:26",
      fetchedAt,
    });

    // KRW where spotBuy == spotSell == 0.50, cashBuy == 0.48
    expect(globalQuotes[2]).toMatchObject({
      bank: "cib_global",
      currency: "KRW",
      spotBuy: 0.5,
      spotSell: 0.5,
      cashBuy: 0.49,
      cashSell: 0.5,
      middleRate: 0.5,
    });
  });
});

describe("Rate anomaly validation", () => {
  it("flags jumps larger than 25% against previous valid quote", () => {
    expect(isAnomalousRateJump(665.43, 66.54)).toBe(true);
    expect(isAnomalousRateJump(665.43, 0)).toBe(true);
    expect(isAnomalousRateJump(665.43, 672.1)).toBe(false);
    expect(isAnomalousRateJump(null, 665.43)).toBe(false);
  });
});
