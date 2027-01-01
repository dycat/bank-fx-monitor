import type { BankCode, FxRateQuote, Rate30DayStats } from "./types";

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

  valid.sort((a, b) => a.metrics.bidAskSpread - b.metrics.bidAskSpread);

  const minSpread = valid[0].metrics.bidAskSpread;
  const maxSpread = valid[valid.length - 1].metrics.bidAskSpread;
  const worstRoundTrip = valid[valid.length - 1].metrics.roundTripCostPer10k;
  const worstOneWay = valid[valid.length - 1].metrics.oneWayCostPer10k;

  return valid.map(({ quote, metrics }) => {
    const isLowestSpread = metrics.bidAskSpread === minSpread;
    const relativeWidthPct =
      maxSpread > 0 ? round2((metrics.bidAskSpread / maxSpread) * 100) : 100;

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

export function compute30DayLowStatus(
  currentSpotSell: number | null | undefined,
  stats: Rate30DayStats | null | undefined,
): Low30DayStatus {
  const sampleCount = stats?.spotSellCount ?? stats?.sampleCount ?? 0;
  const minSpotSell = stats?.minSpotSell ?? null;
  const maxSpotSell = stats?.maxSpotSell ?? null;
  const hasEnoughHistory = sampleCount >= 2 && minSpotSell !== null && minSpotSell > 0;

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
    const raw = ((currentSpotSell - minSpotSell) / (maxSpotSell - minSpotSell)) * 100;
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
