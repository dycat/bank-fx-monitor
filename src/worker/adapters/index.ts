import type { BankCode, FxRateQuote } from "../../shared/types";
import { fetchBocRates } from "./boc";
import { fetchCibRates } from "./cib";
import { deriveCibGlobalLifeRates } from "./cibGlobal";

export interface BankFetchResult {
  bank: BankCode;
  ok: boolean;
  quotes: FxRateQuote[];
  latencyMs: number;
  publishedAt: string | null;
  error: string | null;
}

export async function fetchAllBankRates(
  fetchImpl: typeof fetch = fetch,
): Promise<BankFetchResult[]> {
  const bocStart = Date.now();
  const cibStart = Date.now();

  const [bocSettled, cibSettled] = await Promise.allSettled([
    fetchBocRates(fetchImpl),
    fetchCibRates(fetchImpl),
  ]);

  const results: BankFetchResult[] = [];

  if (bocSettled.status === "fulfilled") {
    results.push({
      bank: "boc",
      ok: true,
      quotes: bocSettled.value,
      latencyMs: Date.now() - bocStart,
      publishedAt: bocSettled.value[0]?.publishedAt ?? null,
      error: null,
    });
  } else {
    results.push({
      bank: "boc",
      ok: false,
      quotes: [],
      latencyMs: Date.now() - bocStart,
      publishedAt: null,
      error:
        bocSettled.reason instanceof Error
          ? bocSettled.reason.message
          : String(bocSettled.reason),
    });
  }

  if (cibSettled.status === "fulfilled") {
    const cibLatency = Date.now() - cibStart;
    const cibQuotes = cibSettled.value;
    const cibGlobalQuotes = deriveCibGlobalLifeRates(cibQuotes);

    results.push({
      bank: "cib",
      ok: true,
      quotes: cibQuotes,
      latencyMs: cibLatency,
      publishedAt: cibQuotes[0]?.publishedAt ?? null,
      error: null,
    });

    results.push({
      bank: "cib_global",
      ok: true,
      quotes: cibGlobalQuotes,
      latencyMs: cibLatency,
      publishedAt: cibGlobalQuotes[0]?.publishedAt ?? null,
      error: null,
    });
  } else {
    const cibLatency = Date.now() - cibStart;
    const errMsg =
      cibSettled.reason instanceof Error
        ? cibSettled.reason.message
        : String(cibSettled.reason);

    results.push({
      bank: "cib",
      ok: false,
      quotes: [],
      latencyMs: cibLatency,
      publishedAt: null,
      error: errMsg,
    });

    results.push({
      bank: "cib_global",
      ok: false,
      quotes: [],
      latencyMs: cibLatency,
      publishedAt: null,
      error: `Upstream CIB fetch failed: ${errMsg}`,
    });
  }

  return results;
}
