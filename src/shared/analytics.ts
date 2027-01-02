import {
  BANKS,
  type BankCode,
  type FxRateQuote,
  type Rate30DayStats,
  type ReferenceRateRecord,
  type SpreadHistoryStats,
} from "./types";

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export interface SpreadMetrics {
  bidAskSpread: number;
  midRate: number;
  spreadPct: number;
  spreadBps: number;
  oneWayCostPer10k: number;
  roundTripCostPer10k: number;
}

export interface BankSpreadComparison {
  bank: BankCode;
  quote: FxRateQuote;
  metrics: SpreadMetrics;
  isLowestSpread: boolean;
  oneWaySavingsVsWorstPer10k: number;
  roundTripSavingsVsWorstPer10k: number;
  relativeWidthPct: number;
}

export interface Low30DayStatus {
  hasEnoughHistory: boolean;
  sampleCount: number;
  minSpotSell: number | null;
  maxSpotSell: number | null;
  pctAboveLow: number | null;
  rangePositionPct: number | null;
  isAt30dLow: boolean;
  isNear30dLow: boolean;
}

export type ExecutionDirection = "buy_fx" | "sell_fx";
export type ExecutionInstrument = "spot" | "cash";
export type SpreadRegimeKind = "narrow" | "normal" | "wide" | "insufficient";

export interface SpreadRegimeInfo {
  regime: SpreadRegimeKind;
  percentileRank: number | null;
  zScore: number | null;
  avgSpreadBps: number | null;
  weekdayAvgSpreadBps: number | null;
  weekendAvgSpreadBps: number | null;
  sampleCount: number;
}

export interface ChannelExecutionRow {
  bank: BankCode;
  quote: FxRateQuote;
  /** Offered rate normalized to CNY per 100 foreign units. */
  offeredRatePer100: number;
  /** Bank's own (buy + sell) / 2 normalized per 100 units (when both sides exist). */
  bankMidPer100: number | null;
  /** Quoted bid-ask spread in percent & bps for the selected instrument. */
  spreadPct: number | null;
  spreadBps: number | null;
  /** Positive = bank charges markup over marketMid; negative = better than marketMid. */
  markupVsMarketMidPct: number | null;
  markupVsMarketMidBps: number | null;
  costVsMarketMidRmb: number | null;
  /** Signed deviation of offeredRate vs parity: (offered - parity) / parity * 100. */
  deviationVsParityPct: number | null;
  deviationVsParityBps: number | null;
  /** Signed RMB difference vs executing at official parity (negative on buy_fx = cheaper than parity). */
  diffVsParityRmb: number | null;
  /** ((bankMid - marketMid) / marketMid) * 10000: negative favors buy_fx, positive favors sell_fx. */
  quoteSkewBps: number | null;
  /** (spotBuy - cashBuy) / spotBuy * 100 when both spot & cash buy exist. */
  cashBuyPenaltyPct: number | null;
  /** Total RMB paid (buy_fx) or received (sell_fx) for foreignAmount. */
  rmbAmount: number;
  /** Positive RMB saved (buy_fx) or extra gained (sell_fx) vs the worst channel. */
  savingsVsWorstRmb: number;
  isBestExecution: boolean;
  isLowestSpread: boolean;
  relativeSpreadWidthPct: number;
  spreadRegime: SpreadRegimeInfo;
}

export interface ChannelExecutionComparison {
  direction: ExecutionDirection;
  instrument: ExecutionInstrument;
  foreignAmount: number;
  /** Composite real-time cross-bank mid-market rate (CNY per 100 foreign units). */
  marketMid: number | null;
  parityRef: ReferenceRateRecord | null;
  /** Cross-bank best-of-breed synthetic spread: (min(sell) - max(buy)) / marketMid * 10000. */
  syntheticSpreadBps: number | null;
  rows: ChannelExecutionRow[];
}

export function calculateSpreadMetrics(
  quote: Pick<FxRateQuote, "spotBuy" | "spotSell" | "unit">,
): SpreadMetrics | null {
  if (
    quote.spotBuy === null ||
    quote.spotSell === null ||
    !Number.isFinite(quote.spotBuy) ||
    !Number.isFinite(quote.spotSell) ||
    quote.spotBuy <= 0 ||
    quote.spotSell <= 0 ||
    quote.unit <= 0
  ) {
    return null;
  }

  const bidAskSpread = round4(Math.max(0, quote.spotSell - quote.spotBuy));
  const midRate = round4((quote.spotBuy + quote.spotSell) / 2);
  const spreadPct = midRate > 0 ? round4((bidAskSpread / midRate) * 100) : 0;
  const spreadBps = round2(spreadPct * 100);
  const roundTripCostPer10k = round2((bidAskSpread / quote.unit) * 10_000);
  const oneWayCostPer10k = round2(roundTripCostPer10k / 2);

  return {
    bidAskSpread,
    midRate,
    spreadPct,
    spreadBps,
    oneWayCostPer10k,
    roundTripCostPer10k,
  };
}

export function compareBankSpreads(
  quotes: FxRateQuote[],
): BankSpreadComparison[] {
  const valid: Array<{ quote: FxRateQuote; metrics: SpreadMetrics }> = [];
  for (const quote of quotes) {
    const metrics = calculateSpreadMetrics(quote);
    if (metrics) {
      valid.push({ quote, metrics });
    }
  }
  if (valid.length === 0) return [];

  // Rank by unit-independent spreadPct so differing quote units never skew ordering
  valid.sort((a, b) => a.metrics.spreadPct - b.metrics.spreadPct);

  const minSpreadPct = valid[0].metrics.spreadPct;
  const maxSpreadPct = valid[valid.length - 1].metrics.spreadPct;
  const worstRoundTrip = Math.max(
    ...valid.map((v) => v.metrics.roundTripCostPer10k),
  );
  const worstOneWay = Math.max(...valid.map((v) => v.metrics.oneWayCostPer10k));

  return valid.map(({ quote, metrics }) => {
    const isLowestSpread = metrics.spreadPct === minSpreadPct;
    const relativeWidthPct =
      maxSpreadPct > 0
        ? round2((metrics.spreadPct / maxSpreadPct) * 100)
        : 100;

    return {
      bank: quote.bank,
      quote,
      metrics,
      isLowestSpread,
      oneWaySavingsVsWorstPer10k: round2(
        Math.max(0, worstOneWay - metrics.oneWayCostPer10k),
      ),
      roundTripSavingsVsWorstPer10k: round2(
        Math.max(0, worstRoundTrip - metrics.roundTripCostPer10k),
      ),
      relativeWidthPct,
    };
  });
}

/**
 * Computes a neutral cross-bank composite mid-market rate normalized to CNY per 100 foreign units.
 * Deduplicates derived channels (e.g. cib_global -> cib) by underlying quote provider before
 * taking the median so no single bank's quote receives double weight.
 */
export function computeCompositeMarketMid(
  quotes: Array<
    Pick<FxRateQuote, "spotBuy" | "spotSell" | "unit"> & { bank?: BankCode }
  >,
): number | null {
  const providerMids = new Map<string, number[]>();
  let anonIdx = 0;

  for (const q of quotes) {
    if (
      q.spotBuy !== null &&
      q.spotSell !== null &&
      Number.isFinite(q.spotBuy) &&
      Number.isFinite(q.spotSell) &&
      q.spotBuy > 0 &&
      q.spotSell > 0 &&
      q.unit > 0
    ) {
      const midPer100 = ((q.spotBuy + q.spotSell) / 2 / q.unit) * 100;
      const providerKey = q.bank
        ? (BANKS[q.bank]?.derivedFrom ?? q.bank)
        : `anon_${anonIdx++}`;
      const bucket = providerMids.get(providerKey);
      if (bucket) {
        bucket.push(midPer100);
      } else {
        providerMids.set(providerKey, [midPer100]);
      }
    }
  }

  const mids: number[] = [];
  for (const bucket of providerMids.values()) {
    const avg = bucket.reduce((acc, v) => acc + v, 0) / bucket.length;
    mids.push(avg);
  }

  if (mids.length === 0) return null;
  mids.sort((a, b) => a - b);
  const midIdx = Math.floor(mids.length / 2);
  if (mids.length % 2 === 1) {
    return round4(mids[midIdx]);
  }
  return round4((mids[midIdx - 1] + mids[midIdx]) / 2);
}

/**
 * Picks the best official middle-rate reference for a currency:
 * prefers CFETS official central parity (`cfets_parity`), falling back to `boc_conversion`.
 */
export function selectParityReference(
  currency: string,
  references: ReferenceRateRecord[],
): ReferenceRateRecord | null {
  const code = currency.toUpperCase();
  let cfets: ReferenceRateRecord | null = null;
  let bocConv: ReferenceRateRecord | null = null;
  for (const ref of references) {
    if (ref.currency.toUpperCase() !== code) continue;
    if (ref.source === "cfets_parity") {
      if (!cfets || ref.rateDate > cfets.rateDate) cfets = ref;
    } else if (ref.source === "boc_conversion") {
      if (!bocConv || ref.rateDate > bocConv.rateDate) bocConv = ref;
    }
  }
  return cfets ?? bocConv;
}

function isBeijingWeekend(isoTimestamp: string): boolean {
  const ms = Date.parse(isoTimestamp);
  if (!Number.isFinite(ms)) return false;
  // Shift to UTC+8 (Asia/Shanghai observes no DST)
  const bjDay = new Date(ms + 8 * 3600 * 1000).getUTCDay();
  return bjDay === 0 || bjDay === 6;
}

function quantile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  if (sortedAsc.length === 1) return sortedAsc[0];
  const idx = (sortedAsc.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedAsc[lo];
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (idx - lo);
}

export interface SpreadHistorySample {
  bank: BankCode;
  currency: string;
  unit: number;
  spotBuy: number | null;
  spotSell: number | null;
  fetchedAt: string;
}

/**
 * Aggregates historical spot spread distributions (min/avg/max/std/P15/P85)
 * and Beijing weekday vs weekend averages per (bank, currency).
 */
export function computeSpreadHistoryStats(
  samples: SpreadHistorySample[],
): SpreadHistoryStats[] {
  const groups = new Map<
    string,
    {
      bank: BankCode;
      currency: string;
      values: number[];
      weekdayVals: number[];
      weekendVals: number[];
    }
  >();

  for (const s of samples) {
    const metrics = calculateSpreadMetrics(s);
    if (!metrics) continue;
    const key = `${s.bank}:${s.currency}`;
    let grp = groups.get(key);
    if (!grp) {
      grp = {
        bank: s.bank,
        currency: s.currency,
        values: [],
        weekdayVals: [],
        weekendVals: [],
      };
      groups.set(key, grp);
    }
    grp.values.push(metrics.spreadBps);
    if (isBeijingWeekend(s.fetchedAt)) {
      grp.weekendVals.push(metrics.spreadBps);
    } else {
      grp.weekdayVals.push(metrics.spreadBps);
    }
  }

  const out: SpreadHistoryStats[] = [];
  for (const grp of groups.values()) {
    const sorted = [...grp.values].sort((a, b) => a - b);
    const n = sorted.length;
    const sum = sorted.reduce((acc, v) => acc + v, 0);
    const avg = sum / n;
    const variance =
      n > 1
        ? sorted.reduce((acc, v) => acc + (v - avg) ** 2, 0) / n
        : 0;
    const std = Math.sqrt(variance);

    const avgOrNull = (arr: number[]): number | null =>
      arr.length > 0
        ? round2(arr.reduce((a, b) => a + b, 0) / arr.length)
        : null;

    out.push({
      bank: grp.bank,
      currency: grp.currency,
      sampleCount: n,
      minSpreadBps: round2(sorted[0]),
      avgSpreadBps: round2(avg),
      maxSpreadBps: round2(sorted[n - 1]),
      stdSpreadBps: round2(std),
      p15SpreadBps: round2(quantile(sorted, 0.15)),
      p50SpreadBps: round2(quantile(sorted, 0.5)),
      p85SpreadBps: round2(quantile(sorted, 0.85)),
      weekdayAvgSpreadBps: avgOrNull(grp.weekdayVals),
      weekendAvgSpreadBps: avgOrNull(grp.weekendVals),
      weekdaySamples: grp.weekdayVals.length,
      weekendSamples: grp.weekendVals.length,
    });
  }

  return out;
}

function estimateEmpiricalPercentile(
  value: number,
  stats: SpreadHistoryStats,
): number {
  if (stats.maxSpreadBps <= stats.minSpreadBps) return 50;
  const p50 = stats.p50SpreadBps ?? stats.avgSpreadBps;
  const knots: Array<[number, number]> = [
    [stats.minSpreadBps, 0],
    [stats.p15SpreadBps, 15],
    [p50, 50],
    [stats.p85SpreadBps, 85],
    [stats.maxSpreadBps, 100],
  ];

  if (value <= knots[0][0]) return 0;
  if (value >= knots[knots.length - 1][0]) return 100;

  for (let i = 0; i < knots.length - 1; i++) {
    const [x0, p0] = knots[i];
    const [x1, p1] = knots[i + 1];
    if (value >= x0 && value <= x1) {
      if (x1 <= x0) return Math.round((p0 + p1) / 2);
      const t = (value - x0) / (x1 - x0);
      return Math.round(p0 + t * (p1 - p0));
    }
  }
  return 50;
}

function classifySpreadRegime(
  currentSpreadBps: number | null,
  stats: SpreadHistoryStats | undefined,
): SpreadRegimeInfo {
  if (currentSpreadBps === null || !stats || stats.sampleCount < 3) {
    return {
      regime: "insufficient",
      percentileRank: null,
      zScore: null,
      avgSpreadBps: stats?.avgSpreadBps ?? null,
      weekdayAvgSpreadBps: stats?.weekdayAvgSpreadBps ?? null,
      weekendAvgSpreadBps: stats?.weekendAvgSpreadBps ?? null,
      sampleCount: stats?.sampleCount ?? 0,
    };
  }

  const zScore =
    stats.stdSpreadBps > 0.01
      ? round2((currentSpreadBps - stats.avgSpreadBps) / stats.stdSpreadBps)
      : 0;

  const percentileRank = estimateEmpiricalPercentile(currentSpreadBps, stats);

  let regime: SpreadRegimeKind = "normal";
  if (
    zScore >= 1.5 ||
    (stats.maxSpreadBps > stats.minSpreadBps &&
      currentSpreadBps > stats.p85SpreadBps &&
      currentSpreadBps - stats.avgSpreadBps >= 2)
  ) {
    regime = "wide";
  } else if (
    zScore <= -1.2 ||
    (stats.maxSpreadBps > stats.minSpreadBps &&
      currentSpreadBps < stats.p15SpreadBps &&
      stats.avgSpreadBps - currentSpreadBps >= 2)
  ) {
    regime = "narrow";
  }

  return {
    regime,
    percentileRank,
    zScore,
    avgSpreadBps: stats.avgSpreadBps,
    weekdayAvgSpreadBps: stats.weekdayAvgSpreadBps,
    weekendAvgSpreadBps: stats.weekendAvgSpreadBps,
    sampleCount: stats.sampleCount,
  };
}

/**
 * Full v2 multi-bank execution & spread comparison for a currency:
 * - Direction-aware ranking (lowest RMB paid for buy_fx, highest RMB received for sell_fx)
 * - Spot or Cash instrument support + cash-buy penalty calculation
 * - Effective markup vs real-time composite marketMid + quote skew
 * - Signed deviation vs official CFETS central parity (or BOC conversion fallback)
 * - 30d spread regime (percentile, Z-score, wide/narrow flag)
 * - Cross-bank synthetic best-of-breed spread
 */
export function compareChannelExecutions(params: {
  quotes: FxRateQuote[];
  direction: ExecutionDirection;
  instrument: ExecutionInstrument;
  foreignAmount: number;
  parityRef?: ReferenceRateRecord | null;
  spreadStatsMap?: ReadonlyMap<string, SpreadHistoryStats>;
}): ChannelExecutionComparison {
  const {
    quotes,
    direction,
    instrument,
    parityRef = null,
    spreadStatsMap,
  } = params;
  const amount =
    Number.isFinite(params.foreignAmount) && params.foreignAmount > 0
      ? params.foreignAmount
      : 10_000;

  const marketMid = computeCompositeMarketMid(quotes);
  const parityPer100 =
    parityRef && parityRef.rate > 0 && parityRef.unit > 0
      ? round4((parityRef.rate / parityRef.unit) * 100)
      : null;

  const toPer100 = (val: number | null, unit: number): number | null => {
    if (val === null || !Number.isFinite(val) || val <= 0 || unit <= 0) {
      return null;
    }
    return round4((val / unit) * 100);
  };

  interface RawRow {
    quote: FxRateQuote;
    offeredRatePer100: number;
    buyPer100: number | null;
    sellPer100: number | null;
    bankMidPer100: number | null;
    spotMidPer100: number | null;
    spreadPct: number | null;
    spreadBps: number | null;
    cashBuyPenaltyPct: number | null;
    rmbAmount: number;
  }

  const rawRows: RawRow[] = [];
  let minSpotSellPer100: number | null = null;
  let maxSpotBuyPer100: number | null = null;

  for (const quote of quotes) {
    const spotBuy100 = toPer100(quote.spotBuy, quote.unit);
    const spotSell100 = toPer100(quote.spotSell, quote.unit);
    const cashBuy100 = toPer100(quote.cashBuy, quote.unit);
    const cashSell100 = toPer100(quote.cashSell, quote.unit);

    if (spotSell100 !== null) {
      minSpotSellPer100 =
        minSpotSellPer100 === null
          ? spotSell100
          : Math.min(minSpotSellPer100, spotSell100);
    }
    if (spotBuy100 !== null) {
      maxSpotBuyPer100 =
        maxSpotBuyPer100 === null
          ? spotBuy100
          : Math.max(maxSpotBuyPer100, spotBuy100);
    }

    const buyPer100 = instrument === "cash" ? cashBuy100 : spotBuy100;
    const sellPer100 = instrument === "cash" ? cashSell100 : spotSell100;
    const offeredRatePer100 = direction === "buy_fx" ? sellPer100 : buyPer100;
    if (offeredRatePer100 === null) continue;

    const bankMidPer100 =
      buyPer100 !== null && sellPer100 !== null
        ? round4((buyPer100 + sellPer100) / 2)
        : null;
    const spotMidPer100 =
      spotBuy100 !== null && spotSell100 !== null
        ? round4((spotBuy100 + spotSell100) / 2)
        : null;

    let spreadPct: number | null = null;
    let spreadBps: number | null = null;
    if (buyPer100 !== null && sellPer100 !== null && bankMidPer100 && bankMidPer100 > 0) {
      const sp = Math.max(0, sellPer100 - buyPer100);
      spreadPct = round4((sp / bankMidPer100) * 100);
      spreadBps = round2(spreadPct * 100);
    }

    const cashBuyPenaltyPct =
      spotBuy100 !== null && cashBuy100 !== null && spotBuy100 > 0
        ? round4(Math.max(0, ((spotBuy100 - cashBuy100) / spotBuy100) * 100))
        : null;

    const rmbAmount = round2((offeredRatePer100 / 100) * amount);

    rawRows.push({
      quote,
      offeredRatePer100,
      buyPer100,
      sellPer100,
      bankMidPer100,
      spotMidPer100,
      spreadPct,
      spreadBps,
      cashBuyPenaltyPct,
      rmbAmount,
    });
  }

  // Rank by best execution for the selected direction
  rawRows.sort((a, b) =>
    direction === "buy_fx"
      ? a.offeredRatePer100 - b.offeredRatePer100
      : b.offeredRatePer100 - a.offeredRatePer100,
  );

  const bestRate = rawRows[0]?.offeredRatePer100 ?? null;
  const worstRmb =
    rawRows.length > 0
      ? direction === "buy_fx"
        ? Math.max(...rawRows.map((r) => r.rmbAmount))
        : Math.min(...rawRows.map((r) => r.rmbAmount))
      : 0;

  const validSpreads = rawRows
    .map((r) => r.spreadBps)
    .filter((v): v is number => v !== null);
  const minSpreadBps = validSpreads.length > 0 ? Math.min(...validSpreads) : null;
  const maxSpreadBps = validSpreads.length > 0 ? Math.max(...validSpreads) : null;

  const syntheticSpreadBps =
    minSpotSellPer100 !== null &&
    maxSpotBuyPer100 !== null &&
    marketMid !== null &&
    marketMid > 0
      ? round2(((minSpotSellPer100 - maxSpotBuyPer100) / marketMid) * 10_000)
      : null;

  const rows: ChannelExecutionRow[] = rawRows.map((r) => {
    // Directional effective markup vs real-time composite marketMid
    let markupVsMarketMidPct: number | null = null;
    let markupVsMarketMidBps: number | null = null;
    let costVsMarketMidRmb: number | null = null;
    if (marketMid !== null && marketMid > 0) {
      const signedDiff =
        direction === "buy_fx"
          ? r.offeredRatePer100 - marketMid
          : marketMid - r.offeredRatePer100;
      markupVsMarketMidPct = round4((signedDiff / marketMid) * 100);
      markupVsMarketMidBps = round2(markupVsMarketMidPct * 100);
      costVsMarketMidRmb = round2((signedDiff / 100) * amount);
    }

    // Signed deviation vs official central parity
    let deviationVsParityPct: number | null = null;
    let deviationVsParityBps: number | null = null;
    let diffVsParityRmb: number | null = null;
    if (parityPer100 !== null && parityPer100 > 0) {
      const diff = r.offeredRatePer100 - parityPer100;
      deviationVsParityPct = round4((diff / parityPer100) * 100);
      deviationVsParityBps = round2(deviationVsParityPct * 100);
      diffVsParityRmb = round2((diff / 100) * amount);
    }

    // Quote skew uses spot mid vs composite spot marketMid
    const quoteSkewBps =
      r.spotMidPer100 !== null && marketMid !== null && marketMid > 0
        ? round2(((r.spotMidPer100 - marketMid) / marketMid) * 10_000)
        : null;

    const savingsVsWorstRmb =
      direction === "buy_fx"
        ? round2(Math.max(0, worstRmb - r.rmbAmount))
        : round2(Math.max(0, r.rmbAmount - worstRmb));

    const relativeSpreadWidthPct =
      r.spreadBps !== null && maxSpreadBps !== null && maxSpreadBps > 0
        ? round2((r.spreadBps / maxSpreadBps) * 100)
        : 0;

    const stats = spreadStatsMap?.get(`${r.quote.bank}:${r.quote.currency}`);
    const spotSpreadForRegime =
      instrument === "spot"
        ? r.spreadBps
        : (calculateSpreadMetrics(r.quote)?.spreadBps ?? null);

    return {
      bank: r.quote.bank,
      quote: r.quote,
      offeredRatePer100: r.offeredRatePer100,
      bankMidPer100: r.bankMidPer100,
      spreadPct: r.spreadPct,
      spreadBps: r.spreadBps,
      markupVsMarketMidPct,
      markupVsMarketMidBps,
      costVsMarketMidRmb,
      deviationVsParityPct,
      deviationVsParityBps,
      diffVsParityRmb,
      quoteSkewBps,
      cashBuyPenaltyPct: r.cashBuyPenaltyPct,
      rmbAmount: r.rmbAmount,
      savingsVsWorstRmb,
      isBestExecution: bestRate !== null && r.offeredRatePer100 === bestRate,
      isLowestSpread:
        r.spreadBps !== null &&
        minSpreadBps !== null &&
        r.spreadBps === minSpreadBps,
      relativeSpreadWidthPct,
      spreadRegime: classifySpreadRegime(spotSpreadForRegime, stats),
    };
  });

  return {
    direction,
    instrument,
    foreignAmount: amount,
    marketMid,
    parityRef,
    syntheticSpreadBps,
    rows,
  };
}

export function compute30DayLowStatus(
  currentSpotSell: number | null | undefined,
  stats: Rate30DayStats | null | undefined,
): Low30DayStatus {
  const sampleCount = stats?.spotSellCount ?? stats?.sampleCount ?? 0;
  const minSpotSell = stats?.minSpotSell ?? null;
  const maxSpotSell = stats?.maxSpotSell ?? null;
  const hasEnoughHistory =
    sampleCount >= 2 && minSpotSell !== null && minSpotSell > 0;

  if (
    currentSpotSell === null ||
    currentSpotSell === undefined ||
    !Number.isFinite(currentSpotSell) ||
    minSpotSell === null ||
    minSpotSell <= 0
  ) {
    return {
      hasEnoughHistory: false,
      sampleCount,
      minSpotSell,
      maxSpotSell,
      pctAboveLow: null,
      rangePositionPct: null,
      isAt30dLow: false,
      isNear30dLow: false,
    };
  }

  const pctAboveLow = round4(
    Math.max(0, ((currentSpotSell - minSpotSell) / minSpotSell) * 100),
  );

  let rangePositionPct: number | null = null;
  if (maxSpotSell !== null && maxSpotSell > minSpotSell) {
    const raw =
      ((currentSpotSell - minSpotSell) / (maxSpotSell - minSpotSell)) * 100;
    rangePositionPct = round2(Math.min(100, Math.max(0, raw)));
  } else if (hasEnoughHistory) {
    rangePositionPct = 0;
  }

  return {
    hasEnoughHistory,
    sampleCount,
    minSpotSell,
    maxSpotSell,
    pctAboveLow,
    rangePositionPct,
    isAt30dLow: hasEnoughHistory && pctAboveLow <= 0.05,
    isNear30dLow: hasEnoughHistory && pctAboveLow <= 0.2,
  };
}
