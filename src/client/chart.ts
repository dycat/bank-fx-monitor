import { calculateSpreadMetrics } from "../shared/analytics";
import type {
  FxRateRecord,
  MonitorRule,
  ReferenceRateRecord,
  ReferenceRateSource,
  SpreadHistoryStats,
} from "../shared/types";

export type ChartMode = "rates" | "spread" | "parity_dev";

export interface ChartPoint {
  fetchedAt: string;
  timeLabel: string;
  spotBuy: number | null;
  spotSell: number | null;
  parity: number | null;
  paritySource: ReferenceRateSource | null;
  spreadBps: number | null;
  sellVsParityPct: number | null;
  buyVsParityPct: number | null;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(5, 16);
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  const hh = String(date.getHours()).padStart(2, "0");
  const mi = String(date.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${mi}`;
}

function toBeijingDate(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso.slice(0, 10);
  const bj = new Date(ms + 8 * 3600 * 1000);
  const y = bj.getUTCFullYear();
  const m = String(bj.getUTCMonth() + 1).padStart(2, "0");
  const d = String(bj.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function pickParityForDate(
  bjDate: string,
  cfetsSorted: ReferenceRateRecord[],
  bocSorted: ReferenceRateRecord[],
): ReferenceRateRecord | null {
  const findLatestOnOrBefore = (
    list: ReferenceRateRecord[],
  ): ReferenceRateRecord | null => {
    let best: ReferenceRateRecord | null = null;
    for (const ref of list) {
      if (ref.rateDate <= bjDate) {
        best = ref;
      } else {
        break;
      }
    }
    return best;
  };

  return findLatestOnOrBefore(cfetsSorted) ?? findLatestOnOrBefore(bocSorted);
}

export function buildChartSeries(params: {
  history: FxRateRecord[];
  referenceHistory: ReferenceRateRecord[];
  unitDivisor: number;
}): ChartPoint[] {
  const { history, referenceHistory, unitDivisor } = params;
  const divisor = unitDivisor > 0 ? unitDivisor : 1;

  const cfetsSorted = referenceHistory
    .filter((r) => r.source === "cfets_parity")
    .sort((a, b) => a.rateDate.localeCompare(b.rateDate));
  const bocSorted = referenceHistory
    .filter((r) => r.source === "boc_conversion")
    .sort((a, b) => a.rateDate.localeCompare(b.rateDate));

  return history.map((record) => {
    const bjDate = toBeijingDate(record.fetchedAt);
    const ref = pickParityForDate(bjDate, cfetsSorted, bocSorted);

    const spotBuy = record.spotBuy !== null ? record.spotBuy / divisor : null;
    const spotSell =
      record.spotSell !== null ? record.spotSell / divisor : null;

    let parity: number | null = null;
    if (ref && ref.rate > 0 && ref.unit > 0 && record.unit > 0) {
      parity = ((ref.rate / ref.unit) * record.unit) / divisor;
    }

    const spreadMetrics = calculateSpreadMetrics(record);
    const spreadBps = spreadMetrics?.spreadBps ?? null;

    let sellVsParityPct: number | null = null;
    let buyVsParityPct: number | null = null;
    if (parity !== null && parity > 0) {
      if (spotSell !== null) {
        sellVsParityPct =
          Math.round(((spotSell - parity) / parity) * 100 * 10000) / 10000;
      }
      if (spotBuy !== null) {
        buyVsParityPct =
          Math.round(((spotBuy - parity) / parity) * 100 * 10000) / 10000;
      }
    }

    return {
      fetchedAt: record.fetchedAt,
      timeLabel: formatShortTime(record.fetchedAt),
      spotBuy,
      spotSell,
      parity,
      paritySource: ref?.source ?? null,
      spreadBps,
      sellVsParityPct,
      buyVsParityPct,
    };
  });
}

function formatReadoutItems(
  pt: ChartPoint,
  mode: ChartMode,
  decimals: number,
): string {
  const parts: string[] = [
    `<span class="chart-readout-time num">${escapeXml(pt.timeLabel)}</span>`,
  ];

  if (mode === "spread") {
    parts.push(
      `<span>点差 <strong class="num">${pt.spreadBps !== null ? `${pt.spreadBps.toFixed(1)} bp` : "—"}</strong></span>`,
    );
    if (pt.spotBuy !== null && pt.spotSell !== null) {
      parts.push(
        `<span class="field-hint num">买 ${pt.spotBuy.toFixed(decimals)} · 卖 ${pt.spotSell.toFixed(decimals)}</span>`,
      );
    }
    return parts.join("");
  }

  if (mode === "parity_dev") {
    const fmtPct = (v: number | null) =>
      v === null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
    parts.push(
      `<span>汇卖偏离 <strong class="num ${pt.sellVsParityPct !== null && pt.sellVsParityPct <= 0 ? "best-cell" : ""}">${fmtPct(pt.sellVsParityPct)}</strong></span>`,
    );
    parts.push(
      `<span>汇买偏离 <strong class="num">${fmtPct(pt.buyVsParityPct)}</strong></span>`,
    );
    if (pt.parity !== null) {
      parts.push(
        `<span class="field-hint num">${pt.paritySource === "cfets_parity" ? "央行中间价" : "中行折算价"} ${pt.parity.toFixed(decimals)}</span>`,
      );
    }
    return parts.join("");
  }

  parts.push(
    `<span>汇买 <strong class="num">${pt.spotBuy !== null ? pt.spotBuy.toFixed(decimals) : "—"}</strong></span>`,
  );
  parts.push(
    `<span>汇卖 <strong class="num">${pt.spotSell !== null ? pt.spotSell.toFixed(decimals) : "—"}</strong></span>`,
  );
  if (pt.parity !== null) {
    const lbl =
      pt.paritySource === "cfets_parity" ? "央行中间价" : "中行折算价";
    parts.push(
      `<span>${lbl} <strong class="num">${pt.parity.toFixed(decimals)}</strong></span>`,
    );
  }
  if (pt.spreadBps !== null) {
    parts.push(
      `<span class="field-hint num">点差 ${pt.spreadBps.toFixed(0)}bp</span>`,
    );
  }
  return parts.join("");
}

export interface RenderHistoryChartParams {
  history: FxRateRecord[];
  referenceHistory?: ReferenceRateRecord[];
  rules: MonitorRule[];
  min30dSell: number | null;
  spreadStats?: SpreadHistoryStats | null;
  mode?: ChartMode;
  unitDivisor: number;
  decimals: number;
}

export interface ChartElementLike {
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  innerHTML: string;
  getBoundingClientRect(): { left: number; width: number };
  addEventListener(
    type: string,
    listener: (ev: { clientX: number }) => void,
  ): void;
}

export interface ChartContainerLike {
  querySelector(selector: string): unknown;
}

export interface RenderedChart {
  html: string;
  bind: (container: ChartContainerLike) => void;
}

export function renderHistoryChart(
  params: RenderHistoryChartParams,
): RenderedChart {
  const {
    history,
    referenceHistory = [],
    rules,
    min30dSell,
    spreadStats = null,
    mode = "rates",
    unitDivisor,
    decimals,
  } = params;

  const noop = () => {};
  if (history.length === 0) {
    return {
      html: `<div class="empty-state">暂无该时间段走势数据</div>`,
      bind: noop,
    };
  }

  const points = buildChartSeries({
    history,
    referenceHistory,
    unitDivisor,
  });

  const width = 920;
  const height = 260;
  const padLeft = 64;
  const padRight = 20;
  const padTop = 18;
  const padBottom = 34;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const xAt = (idx: number) =>
    points.length === 1
      ? padLeft + plotW / 2
      : padLeft + (idx / (points.length - 1)) * plotW;

  const buildLinePath = (
    vals: Array<number | null>,
    yAtFn: (v: number) => number,
  ): string => {
    let d = "";
    let penDown = false;
    vals.forEach((val, idx) => {
      if (val === null) {
        penDown = false;
        return;
      }
      const cmd = penDown ? "L" : "M";
      d += `${cmd}${xAt(idx).toFixed(1)},${yAtFn(val).toFixed(1)} `;
      penDown = true;
    });
    return d.trim();
  };

  const buildStepPath = (
    vals: Array<number | null>,
    yAtFn: (v: number) => number,
  ): string => {
    let d = "";
    let prevY: number | null = null;
    vals.forEach((val, idx) => {
      if (val === null) {
        prevY = null;
        return;
      }
      const x = xAt(idx).toFixed(1);
      const y = yAtFn(val);
      if (prevY === null) {
        d += `M${x},${y.toFixed(1)} `;
      } else {
        d += `H${x} V${y.toFixed(1)} `;
      }
      prevY = y;
    });
    return d.trim();
  };

  // Determine active series & bounds per chart mode
  let primaryVals: Array<number | null> = [];
  let secondaryVals: Array<number | null> = [];
  let parityVals: Array<number | null> = [];
  let allValues: number[] = [];

  const low30dScaled =
    min30dSell !== null && unitDivisor > 0 ? min30dSell / unitDivisor : null;
  const thresholdLines =
    mode === "rates"
      ? rules
          .filter(
            (r) => r.enabled && (r.operator === "gte" || r.operator === "lte"),
          )
          .map((r) => ({
            label: `${r.name} ${(r.threshold / unitDivisor).toFixed(decimals)}`,
            value: r.threshold / unitDivisor,
          }))
      : [];

  if (mode === "spread") {
    primaryVals = points.map((p) => p.spreadBps);
    allValues = [
      ...primaryVals.filter((v): v is number => v !== null),
      ...(spreadStats && spreadStats.sampleCount >= 3
        ? [spreadStats.avgSpreadBps, spreadStats.p85SpreadBps]
        : []),
    ];
    if (allValues.length === 0) {
      return {
        html: `<div class="empty-state">暂无点差走势数据</div>`,
        bind: noop,
      };
    }
  } else if (mode === "parity_dev") {
    primaryVals = points.map((p) => p.buyVsParityPct);
    secondaryVals = points.map((p) => p.sellVsParityPct);
    allValues = [
      0,
      ...primaryVals.filter((v): v is number => v !== null),
      ...secondaryVals.filter((v): v is number => v !== null),
    ];
    if (allValues.length <= 1) {
      return {
        html: `<div class="empty-state">暂无该币种中间价历史数据</div>`,
        bind: noop,
      };
    }
  } else {
    primaryVals = points.map((p) => p.spotBuy);
    secondaryVals = points.map((p) => p.spotSell);
    parityVals = points.map((p) => p.parity);
    allValues = [
      ...primaryVals.filter((v): v is number => v !== null),
      ...secondaryVals.filter((v): v is number => v !== null),
      ...parityVals.filter((v): v is number => v !== null),
      ...(low30dScaled !== null ? [low30dScaled] : []),
      ...thresholdLines.map((t) => t.value),
    ];
    if (allValues.length === 0) {
      return {
        html: `<div class="empty-state">暂无现汇买卖牌价走势数据</div>`,
        bind: noop,
      };
    }
  }

  let minVal = Math.min(...allValues);
  let maxVal = Math.max(...allValues);
  if (maxVal === minVal) {
    const pad =
      mode === "spread"
        ? Math.max(minVal * 0.15, 2)
        : mode === "parity_dev"
          ? 0.2
          : Math.max(minVal * 0.004, 0.005);
    minVal -= pad;
    maxVal += pad;
  } else {
    const span = maxVal - minVal;
    minVal -= span * 0.12;
    maxVal += span * 0.12;
  }
  if (mode === "spread" && minVal < 0) {
    minVal = 0;
  }

  const yAt = (val: number) =>
    padTop + ((maxVal - val) / (maxVal - minVal)) * plotH;

  const formatYAxis = (val: number): string => {
    if (mode === "spread") return `${val.toFixed(0)}bp`;
    if (mode === "parity_dev") return `${val >= 0 ? "+" : ""}${val.toFixed(2)}%`;
    return val.toFixed(decimals);
  };

  const gridLines: string[] = [];
  const tickCount = 4;
  for (let i = 0; i <= tickCount; i++) {
    const val = minVal + ((maxVal - minVal) * i) / tickCount;
    const y = yAt(val);
    gridLines.push(
      `<line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="1" />`,
      `<text x="${padLeft - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="var(--text-muted)" class="num">${escapeXml(formatYAxis(val))}</text>`,
    );
  }

  const xTickIndices =
    points.length <= 4
      ? points.map((_, i) => i)
      : [
          0,
          Math.floor((points.length - 1) / 3),
          Math.floor(((points.length - 1) * 2) / 3),
          points.length - 1,
        ];

  const xLabels = Array.from(new Set(xTickIndices)).map((idx) => {
    const x = xAt(idx);
    return `<text x="${x.toFixed(1)}" y="${height - 8}" text-anchor="middle" font-size="11" fill="var(--text-muted)" class="num">${escapeXml(points[idx].timeLabel)}</text>`;
  });

  // Mode-specific reference overlays & paths
  let overlaysHtml = "";
  let pathsHtml = "";
  let legendHtml = "";
  let ariaLabel = "历史结售汇走势图";

  if (mode === "spread") {
    ariaLabel = "历史点差走势图";
    if (spreadStats && spreadStats.sampleCount >= 3) {
      const yAvg = yAt(spreadStats.avgSpreadBps);
      const yP85 = yAt(spreadStats.p85SpreadBps);
      overlaysHtml += `
        <line x1="${padLeft}" y1="${yAvg.toFixed(1)}" x2="${width - padRight}" y2="${yAvg.toFixed(1)}" stroke="var(--text-muted)" stroke-width="1.2" stroke-dasharray="4 4" />
        <text x="${padLeft + 6}" y="${Math.max(padTop + 12, yAvg - 5).toFixed(1)}" text-anchor="start" font-size="11" fill="var(--text-muted)" class="num">30日均值 ${spreadStats.avgSpreadBps.toFixed(1)}bp</text>
        <line x1="${padLeft}" y1="${yP85.toFixed(1)}" x2="${width - padRight}" y2="${yP85.toFixed(1)}" stroke="var(--warning)" stroke-width="1.2" stroke-dasharray="5 3" />
        <text x="${width - padRight - 4}" y="${Math.max(padTop + 12, yP85 - 5).toFixed(1)}" text-anchor="end" font-size="11" font-weight="600" fill="var(--warning)" class="num">P85 ${spreadStats.p85SpreadBps.toFixed(1)}bp</text>
      `;
    }
    const spreadPath = buildLinePath(primaryVals, yAt);
    pathsHtml = spreadPath
      ? `<path d="${spreadPath}" fill="none" stroke="var(--ink)" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round" />`
      : "";
    legendHtml = `
      <span class="legend-item"><span class="legend-swatch legend-buy"></span>点差 (bp)</span>
      ${spreadStats && spreadStats.sampleCount >= 3 ? `<span class="legend-item"><span class="legend-swatch legend-parity"></span>30日均值</span><span class="legend-item"><span class="legend-swatch legend-rule"></span>P85 走阔线</span>` : ""}
    `;
  } else if (mode === "parity_dev") {
    ariaLabel = "相对中间价偏离走势图";
    const yZero = yAt(0);
    overlaysHtml = `
      <line x1="${padLeft}" y1="${yZero.toFixed(1)}" x2="${width - padRight}" y2="${yZero.toFixed(1)}" stroke="var(--border-strong)" stroke-width="1.25" stroke-dasharray="4 3" />
      <text x="${padLeft + 6}" y="${Math.max(padTop + 12, yZero - 5).toFixed(1)}" text-anchor="start" font-size="11" fill="var(--text-secondary)" class="num">0.00%</text>
    `;
    const buyDevPath = buildLinePath(primaryVals, yAt);
    const sellDevPath = buildLinePath(secondaryVals, yAt);
    pathsHtml = `
      ${buyDevPath ? `<path d="${buyDevPath}" fill="none" stroke="var(--ink)" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round" />` : ""}
      ${sellDevPath ? `<path d="${sellDevPath}" fill="none" stroke="var(--negative)" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round" />` : ""}
    `;
    legendHtml = `
      <span class="legend-item"><span class="legend-swatch legend-sell"></span>汇卖相对中间价</span>
      <span class="legend-item"><span class="legend-swatch legend-buy"></span>汇买相对中间价</span>
    `;
  } else {
    const hasParity = parityVals.some((v) => v !== null);
    const hasCfets = points.some((p) => p.paritySource === "cfets_parity");
    const parityLabel = hasCfets ? "央行中间价" : "中行折算价";

    const low30dOverlay =
      low30dScaled !== null
        ? (() => {
            const y = yAt(low30dScaled);
            return `
              <line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" stroke="var(--positive)" stroke-width="1.25" stroke-dasharray="4 4" />
              <text x="${padLeft + 6}" y="${Math.max(padTop + 12, y - 5).toFixed(1)}" text-anchor="start" font-size="11" font-weight="600" fill="var(--positive)" class="num">30日低点 ${low30dScaled.toFixed(decimals)}</text>
            `;
          })()
        : "";

    const ruleOverlays = thresholdLines
      .map((line) => {
        const y = yAt(line.value);
        return `
          <line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" stroke="var(--warning)" stroke-width="1.25" stroke-dasharray="5 3" />
          <text x="${width - padRight - 4}" y="${Math.max(padTop + 12, y - 5).toFixed(1)}" text-anchor="end" font-size="11" font-weight="600" fill="var(--warning)">${escapeXml(line.label)}</text>
        `;
      })
      .join("");

    overlaysHtml = `${low30dOverlay}${ruleOverlays}`;

    const buyPath = buildLinePath(primaryVals, yAt);
    const sellPath = buildLinePath(secondaryVals, yAt);
    const parityPath = hasParity ? buildStepPath(parityVals, yAt) : "";

    pathsHtml = `
      ${parityPath ? `<path d="${parityPath}" fill="none" stroke="var(--text-secondary)" stroke-width="1.35" stroke-dasharray="6 3" />` : ""}
      ${buyPath ? `<path d="${buyPath}" fill="none" stroke="var(--ink)" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round" />` : ""}
      ${sellPath ? `<path d="${sellPath}" fill="none" stroke="var(--negative)" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round" />` : ""}
    `;

    legendHtml = `
      <span class="legend-item"><span class="legend-swatch legend-buy"></span>现汇买入</span>
      <span class="legend-item"><span class="legend-swatch legend-sell"></span>现汇卖出</span>
      ${hasParity ? `<span class="legend-item"><span class="legend-swatch legend-parity"></span>${parityLabel}</span>` : ""}
      ${low30dScaled !== null ? `<span class="legend-item"><span class="legend-swatch legend-low30"></span>30日低点</span>` : ""}
      ${thresholdLines.length > 0 ? `<span class="legend-item"><span class="legend-swatch legend-rule"></span>规则目标线</span>` : ""}
    `;
  }

  const latestPt = points[points.length - 1];
  const initialReadout = formatReadoutItems(latestPt, mode, decimals);

  const html = `
    <div class="chart-readout" data-chart-readout aria-live="polite">${initialReadout}</div>
    <svg class="chart-svg" data-chart-svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(ariaLabel)}">
      ${gridLines.join("")}
      ${overlaysHtml}
      ${pathsHtml}
      <line class="chart-crosshair" data-crosshair x1="${padLeft}" y1="${padTop}" x2="${padLeft}" y2="${height - padBottom}" stroke="var(--border-strong)" stroke-width="1" stroke-dasharray="3 3" hidden />
      <circle class="chart-hover-dot" data-dot-primary cx="0" cy="0" r="4" fill="var(--ink)" stroke="var(--bg-surface)" stroke-width="1.5" hidden />
      <circle class="chart-hover-dot" data-dot-secondary cx="0" cy="0" r="4" fill="var(--negative)" stroke="var(--bg-surface)" stroke-width="1.5" hidden />
      <rect class="chart-hit-area" data-hit-area x="${padLeft}" y="${padTop}" width="${plotW}" height="${plotH}" fill="transparent" />
      ${xLabels.join("")}
    </svg>
    <div class="chart-legend">${legendHtml}</div>
  `;

  const bind = (container: ChartContainerLike) => {
    const svg = container.querySelector(
      "[data-chart-svg]",
    ) as ChartElementLike | null;
    const hitArea = container.querySelector(
      "[data-hit-area]",
    ) as ChartElementLike | null;
    const readout = container.querySelector(
      "[data-chart-readout]",
    ) as ChartElementLike | null;
    const crosshair = container.querySelector(
      "[data-crosshair]",
    ) as ChartElementLike | null;
    const dotPrimary = container.querySelector(
      "[data-dot-primary]",
    ) as ChartElementLike | null;
    const dotSecondary = container.querySelector(
      "[data-dot-secondary]",
    ) as ChartElementLike | null;
    if (!svg || !hitArea || !readout || !crosshair) return;

    const showIndex = (idx: number) => {
      const clamped = Math.max(0, Math.min(points.length - 1, idx));
      const pt = points[clamped];
      const x = xAt(clamped);

      crosshair.setAttribute("x1", x.toFixed(1));
      crosshair.setAttribute("x2", x.toFixed(1));
      crosshair.removeAttribute("hidden");

      const pVal = primaryVals[clamped] ?? null;
      if (dotPrimary && pVal !== null) {
        dotPrimary.setAttribute("cx", x.toFixed(1));
        dotPrimary.setAttribute("cy", yAt(pVal).toFixed(1));
        dotPrimary.removeAttribute("hidden");
      } else {
        dotPrimary?.setAttribute("hidden", "");
      }

      const sVal = secondaryVals[clamped] ?? null;
      if (dotSecondary && sVal !== null) {
        dotSecondary.setAttribute("cx", x.toFixed(1));
        dotSecondary.setAttribute("cy", yAt(sVal).toFixed(1));
        dotSecondary.removeAttribute("hidden");
      } else {
        dotSecondary?.setAttribute("hidden", "");
      }

      readout.innerHTML = formatReadoutItems(pt, mode, decimals);
    };

    const reset = () => {
      crosshair.setAttribute("hidden", "");
      dotPrimary?.setAttribute("hidden", "");
      dotSecondary?.setAttribute("hidden", "");
      readout.innerHTML = formatReadoutItems(latestPt, mode, decimals);
    };

    const handlePointer = (ev: { clientX: number }) => {
      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0) return;
      const svgX = ((ev.clientX - rect.left) / rect.width) * width;
      const ratio = Math.max(0, Math.min(1, (svgX - padLeft) / plotW));
      const idx =
        points.length <= 1 ? 0 : Math.round(ratio * (points.length - 1));
      showIndex(idx);
    };

    hitArea.addEventListener("pointermove", handlePointer);
    hitArea.addEventListener("pointerdown", handlePointer);
    hitArea.addEventListener("pointerleave", reset);
  };

  return { html, bind };
}

export function renderHistorySvg(params: RenderHistoryChartParams): string {
  return renderHistoryChart(params).html;
}
