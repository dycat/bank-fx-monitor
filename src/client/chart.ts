import type { FxRateRecord, MonitorRule } from "../shared/types";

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

export function renderHistorySvg(params: {
  history: FxRateRecord[];
  rules: MonitorRule[];
  min30dSell: number | null;
  unitDivisor: number;
  decimals: number;
}): string {
  const { history, rules, min30dSell, unitDivisor, decimals } = params;
  if (history.length === 0) {
    return `<div class="empty-state">暂无该时间段的历史走势数据，可点击「立即抓取」采集最新牌价。</div>`;
  }

  const width = 920;
  const height = 260;
  const padLeft = 64;
  const padRight = 20;
  const padTop = 18;
  const padBottom = 34;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const scale = (v: number | null) => (v === null ? null : v / unitDivisor);

  const buyPts = history.map((r) => scale(r.spotBuy));
  const sellPts = history.map((r) => scale(r.spotSell));
  const low30dScaled = scale(min30dSell);

  const thresholdLines = rules
    .filter((r) => r.enabled && (r.operator === "gte" || r.operator === "lte"))
    .map((r) => ({
      label: `${r.name} ${(r.threshold / unitDivisor).toFixed(decimals)}`,
      value: r.threshold / unitDivisor,
    }));

  const allValues = [
    ...buyPts.filter((v): v is number => v !== null),
    ...sellPts.filter((v): v is number => v !== null),
    ...(low30dScaled !== null ? [low30dScaled] : []),
    ...thresholdLines.map((t) => t.value),
  ];

  if (allValues.length === 0) {
    return `<div class="empty-state">该币种暂无现汇买卖牌价曲线数据。</div>`;
  }

  let minVal = Math.min(...allValues);
  let maxVal = Math.max(...allValues);
  if (maxVal === minVal) {
    const pad = Math.max(minVal * 0.004, 0.005);
    minVal -= pad;
    maxVal += pad;
  } else {
    const span = maxVal - minVal;
    minVal -= span * 0.12;
    maxVal += span * 0.12;
  }

  const xAt = (idx: number) =>
    history.length === 1
      ? padLeft + plotW / 2
      : padLeft + (idx / (history.length - 1)) * plotW;

  const yAt = (val: number) =>
    padTop + ((maxVal - val) / (maxVal - minVal)) * plotH;

  const buildPath = (pts: Array<number | null>): string => {
    let d = "";
    pts.forEach((val, idx) => {
      if (val === null) return;
      const cmd = d === "" ? "M" : "L";
      d += `${cmd}${xAt(idx).toFixed(1)},${yAt(val).toFixed(1)} `;
    });
    return d.trim();
  };

  const gridLines: string[] = [];
  const tickCount = 4;
  for (let i = 0; i <= tickCount; i++) {
    const val = minVal + ((maxVal - minVal) * i) / tickCount;
    const y = yAt(val);
    gridLines.push(
      `<line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="1" />`,
      `<text x="${padLeft - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="var(--text-muted)" class="num">${val.toFixed(decimals)}</text>`,
    );
  }

  const xTickIndices =
    history.length <= 4
      ? history.map((_, i) => i)
      : [
          0,
          Math.floor((history.length - 1) / 3),
          Math.floor(((history.length - 1) * 2) / 3),
          history.length - 1,
        ];

  const xLabels = Array.from(new Set(xTickIndices)).map((idx) => {
    const x = xAt(idx);
    const label = formatShortTime(history[idx].fetchedAt);
    return `<text x="${x.toFixed(1)}" y="${height - 8}" text-anchor="middle" font-size="11" fill="var(--text-muted)" class="num">${escapeXml(label)}</text>`;
  });

  const low30dOverlay =
    low30dScaled !== null
      ? (() => {
          const y = yAt(low30dScaled);
          return `
            <line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" stroke="var(--positive)" stroke-width="1.25" stroke-dasharray="4 4" />
            <text x="${padLeft + 6}" y="${Math.max(padTop + 12, y - 5).toFixed(1)}" text-anchor="start" font-size="11" font-weight="600" fill="var(--positive)" class="num">30日购汇低点 ${low30dScaled.toFixed(decimals)}</text>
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

  const buyPath = buildPath(buyPts);
  const sellPath = buildPath(sellPts);

  const dots = history
    .map((r, idx) => {
      const x = xAt(idx).toFixed(1);
      const sb = buyPts[idx];
      const ss = sellPts[idx];
      const tip = `${formatShortTime(r.fetchedAt)} | 汇买 ${sb !== null ? sb.toFixed(decimals) : "—"} | 汇卖 ${ss !== null ? ss.toFixed(decimals) : "—"}`;
      return `
        ${sb !== null ? `<circle cx="${x}" cy="${yAt(sb).toFixed(1)}" r="2.75" fill="var(--ink)"><title>${escapeXml(tip)}</title></circle>` : ""}
        ${ss !== null ? `<circle cx="${x}" cy="${yAt(ss).toFixed(1)}" r="2.75" fill="var(--negative)"><title>${escapeXml(tip)}</title></circle>` : ""}
      `;
    })
    .join("");

  return `
    <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="历史结售汇走势图">
      ${gridLines.join("")}
      ${low30dOverlay}
      ${ruleOverlays}
      ${buyPath ? `<path d="${buyPath}" fill="none" stroke="var(--ink)" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round" />` : ""}
      ${sellPath ? `<path d="${sellPath}" fill="none" stroke="var(--negative)" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round" />` : ""}
      ${history.length <= 60 ? dots : ""}
      ${xLabels.join("")}
    </svg>
    <div class="chart-legend">
      <span class="legend-item"><span class="legend-swatch legend-buy"></span>现汇买入（结汇）</span>
      <span class="legend-item"><span class="legend-swatch legend-sell"></span>现汇卖出（购汇）</span>
      ${low30dScaled !== null ? `<span class="legend-item"><span class="legend-swatch legend-low30"></span>30日购汇低点</span>` : ""}
      ${thresholdLines.length > 0 ? `<span class="legend-item"><span class="legend-swatch legend-rule"></span>规则目标线</span>` : ""}
    </div>
  `;
}
