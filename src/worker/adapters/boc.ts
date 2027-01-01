import type { FxRateQuote } from "../../shared/types";
import { parsePositiveRate } from "./validation";

const BOC_URLS = [
  "https://www.bankofchina.com/sourcedb/whpj/enindex_1619.html",
  "https://www.boc.cn/sourcedb/whpj/enindex_1619.html",
];

const FALLBACK_CURRENCY_NAMES: Record<string, string> = {
  USD: "美元",
  HKD: "港币",
  AUD: "澳大利亚元",
  EUR: "欧元",
  JPY: "日元",
  GBP: "英镑",
  CAD: "加拿大元",
  SGD: "新加坡元",
  NZD: "新西兰元",
  THB: "泰国铢",
  KRW: "韩国元",
  MOP: "澳门元",
  CHF: "瑞士法郎",
  SEK: "瑞典克朗",
  RUB: "卢布",
  DKK: "丹麦克朗",
  IDR: "印尼卢比",
  NOK: "挪威克朗",
  AED: "阿联酋迪拉姆",
  TWD: "新台币",
  PHP: "菲律宾比索",
  ZAR: "南非兰特",
  SAR: "沙特里亚尔",
  MYR: "林吉特",
  MXN: "墨西哥比索",
};

function stripTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizePublishedAt(raw: string): string {
  const cleaned = stripTags(raw).replace(/\//g, "-");
  return cleaned || new Date().toISOString().replace("T", " ").slice(0, 19);
}

/**
 * Parses BOC's enindex_1619.html exchange rate table.
 * Each currency row carries data-currency="<Chinese name>" on <tr> and 7 <td> cells:
 * [ISO Code, Buying Rate, Cash Buying Rate, Selling Rate, Cash Selling Rate, Middle Rate, Pub Time].
 */
export function parseBocHtml(html: string, fetchedAt: string): FxRateQuote[] {
  const quotes: FxRateQuote[] = [];
  const rowRegex = /<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi;
  const tdRegex = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;

  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRegex.exec(html)) !== null) {
    const attrs = rowMatch[1] ?? "";
    const body = rowMatch[2] ?? "";

    const cells: string[] = [];
    let tdMatch: RegExpExecArray | null;
    tdRegex.lastIndex = 0;
    while ((tdMatch = tdRegex.exec(body)) !== null) {
      cells.push(stripTags(tdMatch[1] ?? ""));
    }

    if (cells.length < 7) continue;

    const currency = cells[0].toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) continue;

    const spotBuy = parsePositiveRate(cells[1]);
    const cashBuy = parsePositiveRate(cells[2]);
    const spotSell = parsePositiveRate(cells[3]);
    const cashSell = parsePositiveRate(cells[4]);
    const middleRate = parsePositiveRate(cells[5]);

    if (
      spotBuy === null &&
      cashBuy === null &&
      spotSell === null &&
      cashSell === null
    ) {
      continue;
    }

    const nameAttrMatch = /data-currency=['"]([^'"]+)['"]/i.exec(attrs);
    const currencyName =
      nameAttrMatch?.[1]?.trim() ||
      FALLBACK_CURRENCY_NAMES[currency] ||
      currency;

    quotes.push({
      bank: "boc",
      currency,
      currencyName,
      unit: 100,
      spotBuy,
      cashBuy,
      spotSell,
      cashSell,
      middleRate,
      publishedAt: normalizePublishedAt(cells[6]),
      fetchedAt,
    });
  }

  if (quotes.length === 0) {
    throw new Error("No valid BOC FX rows parsed from upstream HTML");
  }

  return quotes;
}

export async function fetchBocRates(
  fetchImpl: typeof fetch = fetch,
): Promise<FxRateQuote[]> {
  const fetchedAt = new Date().toISOString();
  let lastError: unknown;

  for (const url of BOC_URLS) {
    try {
      const response = await fetchImpl(url, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (compatible; BankFxMonitor/1.0; +https://github.com/dycat/bank-fx-monitor)",
          Accept: "text/html,application/xhtml+xml",
        },
        signal: AbortSignal.timeout(10_000),
      });

      if (!response.ok) {
        throw new Error(`BOC HTTP ${response.status} from ${url}`);
      }

      const contentLength = Number(response.headers.get("content-length") ?? "0");
      if (contentLength > 2_000_000) {
        throw new Error(`BOC response too large: ${contentLength} bytes`);
      }

      const html = await response.text();
      return parseBocHtml(html, fetchedAt);
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(`Failed to fetch BOC FX rates: ${String(lastError)}`);
}
