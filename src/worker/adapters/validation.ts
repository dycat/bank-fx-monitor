export function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

export function parsePositiveRate(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/&nbsp;/gi, "").replace(/,/g, "").trim();
  if (!cleaned || cleaned === "-" || cleaned === "--") return null;
  const parsed = Number.parseFloat(cleaned);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return round4(parsed);
}

/**
 * Guards against upstream HTML/JSON layout changes producing bogus numbers
 * (e.g. 0 or a decimal-shifted value) that would trigger false <= or >= alerts.
 */
export function isAnomalousRateJump(
  previous: number | null | undefined,
  current: number | null | undefined,
  maxRatio = 0.25,
): boolean {
  if (current === null || current === undefined) return false;
  if (!Number.isFinite(current) || current <= 0) return true;
  if (previous === null || previous === undefined || previous <= 0) return false;
  const ratio = Math.abs(current - previous) / previous;
  return ratio > maxRatio;
}
