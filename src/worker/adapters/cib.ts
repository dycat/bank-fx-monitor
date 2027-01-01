import type { FxRateQuote } from "../../shared/types";
import { parsePositiveRate, round4 } from "./validation";

const CIB_PAGE_URL =
  "https://personalbank.cib.com.cn/pers/main/pubinfo/ifxQuotationQuery.do";
const CIB_LIST_URL =
  "https://personalbank.cib.com.cn/pers/main/pubinfo/ifxQuotationQuery/list";

export interface CibGridResponse {
  rows?: Array<{
    id?: string;
    cell?: string[];
  }>;
}

/**
 * Extracts timestamp from CIB page header:
 * e.g. "日期： 2027年01月01日 星期五 15:53:26" -> "2027-01-01 15:53:26"
 */
export function parseCibPublishedAt(html: string): string {
  const match =
    /(\d{4})年(\d{1,2})月(\d{1,2})日[^\d]*(\d{1,2}:\d{2}:\d{2})/.exec(html);
  if (match) {
    const [, year, month, day, time] = match;
    return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")} ${time}`;
  }
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

/**
 * Parses CIB jqGrid JSON payload.
 * Cell order: [currencyName, currencyCode, currUnit, ifxBuyPrice, ifxSalePrice, cashBuyPrice, cashSalePrice]
 */
export function parseCibJson(
  payload: CibGridResponse,
  publishedAt: string,
  fetchedAt: string,
): FxRateQuote[] {
  const rows = Array.isArray(payload?.rows) ? payload.rows : [];
  const quotes: FxRateQuote[] = [];

  for (const row of rows) {
    const cell = Array.isArray(row?.cell) ? row.cell : [];
    if (cell.length < 7) continue;

    const currencyName = (cell[0] ?? "").trim();
    const currency = (cell[1] ?? "").trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) continue;

    const unit = parsePositiveRate(cell[2]) ?? 100;
    const spotBuy = parsePositiveRate(cell[3]);
    const spotSell = parsePositiveRate(cell[4]);
    const cashBuy = parsePositiveRate(cell[5]);
    const cashSell = parsePositiveRate(cell[6]);

    if (
      spotBuy === null &&
      spotSell === null &&
      cashBuy === null &&
      cashSell === null
    ) {
      continue;
    }

    const middleRate =
      spotBuy !== null && spotSell !== null
        ? round4((spotBuy + spotSell) / 2)
        : cashBuy !== null && cashSell !== null
          ? round4((cashBuy + cashSell) / 2)
          : null;

    quotes.push({
      bank: "cib",
      currency,
      currencyName: currencyName || currency,
      unit,
      spotBuy,
      cashBuy,
      spotSell,
      cashSell,
      middleRate,
      publishedAt,
      fetchedAt,
    });
  }

  if (quotes.length === 0) {
    throw new Error("No valid CIB FX rows parsed from upstream JSON");
  }

  return quotes;
}

function extractCookies(headers: Headers): string {
  const getSetCookie = (
    headers as Headers & { getSetCookie?: () => string[] }
  ).getSetCookie;
  const rawCookies =
    typeof getSetCookie === "function"
      ? getSetCookie.call(headers)
      : headers.get("set-cookie")
        ? [headers.get("set-cookie")!]
        : [];

  return rawCookies
    .map((cookie) => cookie.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ");
}

export async function fetchCibRates(
  fetchImpl: typeof fetch = fetch,
): Promise<FxRateQuote[]> {
  const fetchedAt = new Date().toISOString();

  const pageRes = await fetchImpl(CIB_PAGE_URL, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      Accept: "text/html,application/xhtml+xml",
    },
    signal: AbortSignal.timeout(10_000),
  });

  if (!pageRes.ok) {
    throw new Error(`CIB landing page HTTP ${pageRes.status}`);
  }

  const pageHtml = await pageRes.text();
  const publishedAt = parseCibPublishedAt(pageHtml);
  const cookieHeader = extractCookies(pageRes.headers);

  const listUrl = `${CIB_LIST_URL}?_search=false&dataSet.nd=${Date.now()}&dataSet.rows=80&dataSet.page=1&dataSet.sidx=&dataSet.sord=asc`;
  const listHeaders: Record<string, string> = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    Accept: "application/json, text/javascript, */*; q=0.01",
    Referer: CIB_PAGE_URL,
    "X-Requested-With": "XMLHttpRequest",
  };
  if (cookieHeader) {
    listHeaders.Cookie = cookieHeader;
  }

  const listRes = await fetchImpl(listUrl, {
    headers: listHeaders,
    signal: AbortSignal.timeout(10_000),
  });

  if (!listRes.ok) {
    throw new Error(`CIB JSON API HTTP ${listRes.status}`);
  }

  const payload = (await listRes.json()) as CibGridResponse;
  return parseCibJson(payload, publishedAt, fetchedAt);
}
