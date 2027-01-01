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
  unitDivisor: number;
}): string {
  const { history, rules, unitDivisor } = params;
  if (history.length === 0) {
    return `<div class="empty-state">暂无该时间段的历史走势数据，请点击「立即抓取」采集最新牌价。</div>`;
  }

  const width = 880;
  const height = 280;
  const padLeft = 64;
  const padRight = 24;
  const padTop = 20;
  const padBottom = 38;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const scale = (v: number | null) =>
    v === null ? null : v / unitDivisor;

  const buyPts = history.map((r) => scale(r.spotBuy));
  const sellPts = history.map((r) => scale(r.spotSell));
  const thresholdLines = rules
    .filter((r) => r.enabled && (r.operator === "gte" || r.operator === "lte"))
    .map((r) => ({
      label: `${r.name} (${(r.threshold / unitDivisor).toFixed(4)})`,
      value: r.threshold / unitDivisor,
    }));

  const allValues = [
    ...buyPts.filter((v): v is number => v !== null),
    ...sellPts.filter((v): v is number => v !== null),
    ...thresholdLines.map((t) => t.value),
  ];

  if (allValues.length === 0) {
    return `<div class="empty-state">该币种暂无现汇买卖牌价曲线数据。</div>`;
  }

  let minVal = Math.min(...allValues);
  let maxVal = Math.max(...allValues);
  if (maxVal === minVal) {
    const pad = Math.max(minVal * 0.005, 0.01);
    minVal -= pad;
    maxVal += pad;
  } else {
    const span = maxVal - minVal;
    minVal -= span * 0.1;
    maxVal += span * 0.1;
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
      `<line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 3" />`,
      `<text x="${padLeft - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="var(--text-muted)" class="num">${val.toFixed(unitDivisor === 1 ? 2 : 4)}</text>`,
    );
  }

  const xTickIndices =
    history.length <= 4
      ? history.map((_, i) => i)
      : [0, Math.floor((history.length - 1) / 3), Math.floor(((history.length - 1) * 2) / 3), history.length - 1];

  const xLabels = Array.from(new Set(xTickIndices)).map((idx) => {
    const x = xAt(idx);
    const label = formatShortTime(history[idx].fetchedAt);
    return `<text x="${x.toFixed(1)}" y="${height - 10}" text-anchor="middle" font-size="11" fill="var(--text-muted)" class="num">${escapeXml(label)}</text>`;
  });

  const ruleOverlays = thresholdLines
    .map((line) => {
      const y = yAt(line.value);
      return `
        <line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" stroke="var(--warning)" stroke-width="1.5" stroke-dasharray="6 4" />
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
      const tip = `${formatShortTime(r.fetchedAt)} | 汇买: ${sb !== null ? sb.toFixed(4) : "-"} | 汇卖: ${ss !== null ? ss.toFixed(4) : "-"}`;
      return `
        ${sb !== null ? `<circle cx="${x}" cy="${yAt(sb).toFixed(1)}" r="3" fill="var(--positive)"><title>${escapeXml(tip)}</title></circle>` : ""}
        ${ss !== null ? `<circle cx="${x}" cy="${yAt(ss).toFixed(1)}" r="3" fill="var(--negative)"><title>${escapeXml(tip)}</title></circle>` : ""}
      `;
    })
    .join("");

  return `
    <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="历史结售汇走势图">
      ${gridLines.join("")}
      ${ruleOverlays}
      ${buyPath ? `<path d="${buyPath}" fill="none" stroke="var(--positive)" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" />` : ""}
      ${sellPath ? `<path d="${sellPath}" fill="none" stroke="var(--negative)" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" />` : ""}
      ${history.length <= 60 ? dots : ""}
      ${xLabels.join("")}
    </svg>
    <div class="chart-legend">
      <span class="legend-item"><span class="legend-swatch" style="background:var(--positive)"></span>现汇买入价（结汇）</span>
      <span class="legend-item"><span class="legend-swatch" style="background:var(--negative)"></span>现汇卖出价（购汇）</span>
      ${thresholdLines.length > 0 ? `<span class="legend-item"><span class="legend-swatch" style="background:var(--warning)"></span>监控目标阈值线</span>` : ""}
    </div>
  `;
}
