import type { FxRateQuote, ReferenceRateRecord } from "../../shared/types";
import { parsePositiveRate, round4 } from "./validation";

const CFETS_CCPR_URL =
  "https://www.chinamoney.com.cn/r/cms/www/chinamoney/data/fx/ccpr.json";

export interface CfetsCcprPayload {
  data?: {
    lastDate?: string;
  };
  head?: {
    ts?: string;
  };
  records?: Array<{
    vrtEName?: string;
    price?: string | number;
  }>;
}

function getBeijingDateString(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const y = parts.find((p) => p.type === "year")?.value ?? "2027";
  const m = parts.find((p) => p.type === "month")?.value ?? "01";
  const d = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${y}-${m}-${d}`;
}

function extractDateFromTimestamp(raw: string | undefined, fallbackDate: string): string {
  if (!raw) return fallbackDate;
  const match = /(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(raw);
  if (!match) return fallbackDate;
  return `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
}

/**
 * Parses CFETS official CNY Central Parity Rate (CCPR) JSON.
 * Handles:
 * - Direct pairs: "USD/CNY" -> rate * 100 (per 100 foreign currency)
 * - Scaled direct pairs: "100JPY/CNY" -> rate * (100 / 100)
 * - Inverted pairs: "CNY/THB", "CNY/KRW" -> (100 / rate)
 */
export function parseCfetsCcprJson(
  payload: CfetsCcprPayload,
  fetchedAt: string,
): ReferenceRateRecord[] {
  const records = Array.isArray(payload?.records) ? payload.records : [];
  const fallbackDate = getBeijingDateString(new Date(fetchedAt));
  const rawLastDate = payload?.data?.lastDate?.trim() || "";
  const rateDate = extractDateFromTimestamp(rawLastDate, fallbackDate);
  const publishedAt = rawLastDate || `${rateDate} 09:15`;

  const out: ReferenceRateRecord[] = [];
  const seen = new Set<string>();

  for (const rec of records) {
    const pair = String(rec?.vrtEName ?? "")
      .trim()
      .toUpperCase();
    const rawPrice = parsePositiveRate(
      rec?.price !== undefined && rec?.price !== null ? String(rec.price) : "",
    );
    if (!pair || rawPrice === null) continue;

    let currency: string | null = null;
    let ratePer100: number | null = null;

    const directMatch = /^(\d*)([A-Z]{3})\/CNY$/.exec(pair);
    if (directMatch) {
      const unitMult = directMatch[1] ? Number(directMatch[1]) : 1;
      currency = directMatch[2];
      if (Number.isFinite(unitMult) && unitMult > 0) {
        ratePer100 = round4((rawPrice / unitMult) * 100);
      }
    } else {
      const invertedMatch = /^CNY\/(\d*)([A-Z]{3})$/.exec(pair);
      if (invertedMatch) {
        const unitMult = invertedMatch[1] ? Number(invertedMatch[1]) : 1;
        currency = invertedMatch[2];
        if (Number.isFinite(unitMult) && unitMult > 0) {
          ratePer100 = round4((unitMult / rawPrice) * 100);
        }
      }
    }

    if (!currency || ratePer100 === null || ratePer100 <= 0) continue;
    if (seen.has(currency)) continue;
    seen.add(currency);

    out.push({
      source: "cfets_parity",
      currency,
      unit: 100,
      rate: ratePer100,
      rateDate,
      publishedAt,
      fetchedAt,
    });
  }

  if (out.length === 0) {
    throw new Error("No valid CFETS central parity records parsed");
  }

  return out;
}

/**
 * Extracts BOC conversion rate (`middleRate`) as a fallback/cross-check reference benchmark.
 */
export function extractBocConversionReferences(
  bocQuotes: FxRateQuote[],
): ReferenceRateRecord[] {
  const out: ReferenceRateRecord[] = [];
  for (const q of bocQuotes) {
    if (
      q.bank !== "boc" ||
      q.middleRate === null ||
      !Number.isFinite(q.middleRate) ||
      q.middleRate <= 0 ||
      q.unit <= 0
    ) {
      continue;
    }
    const ratePer100 = round4((q.middleRate / q.unit) * 100);
    const rateDate = extractDateFromTimestamp(
      q.publishedAt,
      getBeijingDateString(new Date(q.fetchedAt)),
    );
    out.push({
      source: "boc_conversion",
      currency: q.currency,
      unit: 100,
      rate: ratePer100,
      rateDate,
      publishedAt: q.publishedAt,
      fetchedAt: q.fetchedAt,
    });
  }
  return out;
}

export async function fetchCfetsParityRates(
  fetchImpl: typeof fetch = fetch,
): Promise<ReferenceRateRecord[]> {
  const fetchedAt = new Date().toISOString();
  const url = `${CFETS_CCPR_URL}?t=${Date.now()}`;
  const response = await fetchImpl(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      Accept: "application/json, text/javascript, */*; q=0.01",
      Referer: "https://www.chinamoney.com.cn/chinese/bkccpr/",
    },
    signal: AbortSignal.timeout(8_000),
  });

  if (!response.ok) {
    throw new Error(`CFETS HTTP ${response.status}`);
  }

  const payload = (await response.json()) as CfetsCcprPayload;
  return parseCfetsCcprJson(payload, fetchedAt);
}
