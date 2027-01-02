import {
  calculateSpreadMetrics,
  compareChannelExecutions,
  compute30DayLowStatus,
  selectParityReference,
  type ExecutionDirection,
  type ExecutionInstrument,
} from "../shared/analytics";
import {
  BANKS,
  BANK_LIST,
  DEFAULT_CURRENCIES,
  OPERATOR_LABELS,
  RATE_FIELD_LABELS,
  type AlertLogEntry,
  type BankCode,
  type BarkChannelConfig,
  type ChannelType,
  type FxRateRecord,
  type MonitorRule,
  type NotificationChannelView,
  type NotifyHubChannelConfig,
  type Rate30DayStats,
  type RateField,
  type ReferenceRateRecord,
  type RuleOperator,
  type SmtpChannelConfig,
  type SourceStatus,
  type SpreadHistoryStats,
  type TriggerMode,
} from "../shared/types";
import { api, ApiError, type AuthMeResponse } from "./api";
import { renderHistoryChart, type ChartMode } from "./chart";

type PageKey = "dashboard" | "rules" | "channels" | "logs";
type CompareMode = "rates" | "spread";
type BenchmarkMode = "parity" | "market_mid";

interface AppState {
  auth: AuthMeResponse | null;
  page: PageKey;
  loading: boolean;
  refreshing: boolean;
  unitDivisor: 1 | 100;
  selectedCurrency: string;
  compareMode: CompareMode;
  execDirection: ExecutionDirection;
  execInstrument: ExecutionInstrument;
  execBenchmark: BenchmarkMode;
  execAmount: number;
  execAmountText: string;
  searchQuery: string;
  chartBank: BankCode;
  chartRange: "24h" | "7d" | "30d" | "90d";
  chartMode: ChartMode;
  sources: SourceStatus[];
  rates: FxRateRecord[];
  stats30d: Rate30DayStats[];
  referenceRates: ReferenceRateRecord[];
  spreadStats30d: SpreadHistoryStats[];
  history: FxRateRecord[];
  referenceHistory: ReferenceRateRecord[];
  rules: MonitorRule[];
  channels: NotificationChannelView[];
  logs: AlertLogEntry[];
  testingChannelId: string | null;
}

const state: AppState = {
  auth: null,
  page: "dashboard",
  loading: true,
  refreshing: false,
  unitDivisor: 1,
  selectedCurrency: "USD",
  compareMode: "rates",
  execDirection: "buy_fx",
  execInstrument: "spot",
  execBenchmark: "parity",
  execAmount: 10_000,
  execAmountText: "10000",
  searchQuery: "",
  chartBank: "cib_global",
  chartRange: "30d",
  chartMode: "rates",
  sources: [],
  rates: [],
  stats30d: [],
  referenceRates: [],
  spreadStats30d: [],
  history: [],
  referenceHistory: [],
  rules: [],
  channels: [],
  logs: [],
  testingChannelId: null,
};

let activeChartBinder: ((container: HTMLElement) => void) | null = null;

function escapeHtml(text: unknown): string {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showToast(
  message: string,
  variant: "info" | "ok" | "error" = "info",
): void {
  const region = document.getElementById("toast-region");
  if (!region) return;
  const el = document.createElement("div");
  el.className = `toast ${variant === "ok" ? "toast-ok" : variant === "error" ? "toast-error" : ""}`;
  el.textContent = message;
  region.appendChild(el);
  window.setTimeout(() => el.remove(), 4500);
}

/**
 * Uniform fixed decimal precision per currency so columns align vertically.
 */
function getDecimalsForCurrency(currency: string, divisor: 1 | 100): number {
  if (divisor === 100) return 4;
  const sample = state.rates.find(
    (r) => r.currency === currency && (r.spotSell ?? r.cashSell) !== null,
  );
  const ref = sample?.spotSell ?? sample?.cashSell ?? 100;
  return ref < 20 ? 4 : 3;
}

function formatRateFixed(
  val: number | null | undefined,
  divisor: 1 | 100,
  decimals: number,
): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return (val / divisor).toFixed(decimals);
}

function formatRmb(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return `¥${val.toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatIsoLocal(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    hour12: false,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function attachLightDismissFallback(dialog: HTMLDialogElement): void {
  if ("closedBy" in HTMLDialogElement.prototype) return;
  const isOutside = (e: PointerEvent) => {
    const r = dialog.getBoundingClientRect();
    return (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    );
  };
  let pressedOutside = false;
  dialog.addEventListener("pointerdown", (e) => {
    pressedOutside = isOutside(e);
  });
  dialog.addEventListener("pointerup", (e) => {
    if (pressedOutside && isOutside(e)) dialog.close();
  });
}

async function loadAllData(): Promise<void> {
  const [latestRes, rulesRes, channelsRes, logsRes] = await Promise.all([
    api.getLatestRates(),
    api.listRules(),
    api.listChannels(),
    api.listAlertLogs(100),
  ]);
  state.sources = latestRes.sources;
  state.rates = latestRes.rates;
  state.stats30d = latestRes.stats30d ?? [];
  state.referenceRates = latestRes.referenceRates ?? [];
  state.spreadStats30d = latestRes.spreadStats30d ?? [];
  state.rules = rulesRes.rules;
  state.channels = channelsRes.channels;
  state.logs = logsRes.logs;

  await loadHistory();
}

async function loadHistory(): Promise<void> {
  try {
    const res = await api.getHistory(
      state.chartBank,
      state.selectedCurrency,
      state.chartRange,
    );
    state.history = res.history;
    state.referenceHistory = res.referenceHistory ?? [];
  } catch {
    state.history = [];
    state.referenceHistory = [];
  }
}

function getAvailableCurrencies(): string[] {
  const seen = new Set<string>(DEFAULT_CURRENCIES);
  for (const rate of state.rates) {
    seen.add(rate.currency);
  }
  return Array.from(seen);
}

function getCurrencyName(code: string): string {
  const match = state.rates.find((r) => r.currency === code);
  if (match) return match.currencyName;
  const names: Record<string, string> = {
    USD: "美元",
    HKD: "港币",
    JPY: "日元",
    EUR: "欧元",
    GBP: "英镑",
    AUD: "澳大利亚元",
    CAD: "加拿大元",
    SGD: "新加坡元",
    CHF: "瑞士法郎",
    NZD: "新西兰元",
  };
  return names[code] ?? code;
}

function findQuote(bank: BankCode, currency: string): FxRateRecord | undefined {
  return state.rates.find((r) => r.bank === bank && r.currency === currency);
}

function findStats30d(
  bank: BankCode,
  currency: string,
): Rate30DayStats | undefined {
  return state.stats30d.find((s) => s.bank === bank && s.currency === currency);
}

function findSpreadStats30d(
  bank: BankCode,
  currency: string,
): SpreadHistoryStats | undefined {
  return state.spreadStats30d.find(
    (s) => s.bank === bank && s.currency === currency,
  );
}

/**
 * Picks the lowest active spotSell quote for a currency across all monitored banks,
 * unifying the 30-day low baseline between the top opportunity strip and comparison table.
 */
function findBestSpotSellQuote(currency: string): FxRateRecord | undefined {
  let best: FxRateRecord | undefined;
  for (const bankMeta of BANK_LIST) {
    const q = findQuote(bankMeta.code, currency);
    if (!q || q.spotSell === null || q.spotSell <= 0) continue;
    if (!best || q.spotSell < best.spotSell!) {
      best = q;
    }
  }
  return best;
}

function renderAuthScreen(): string {
  const auth = state.auth!;

  if (!auth.authConfigured) {
    return `
      <main class="auth-screen">
        <section class="auth-card" aria-labelledby="setup-title">
          <h1 id="setup-title">认证未配置</h1>
          <p class="setup-label">Cloudflare Access</p>
          <div class="code-block">CF_ACCESS_TEAM_DOMAIN=https://&lt;your-team&gt;.cloudflareaccess.com
CF_ACCESS_AUD=&lt;your-application-aud-tag&gt;</div>
          <p class="setup-label">管理密码</p>
          <div class="code-block">npx wrangler secret put ADMIN_PASSWORD --name bank-fx-monitor
npx wrangler secret put ENCRYPTION_KEY --name bank-fx-monitor</div>
        </section>
      </main>
    `;
  }

  if (!auth.passwordEnabled && auth.accessEnabled) {
    return `
      <main class="auth-screen">
        <section class="auth-card" aria-labelledby="access-title">
          <h1 id="access-title">Cloudflare Access</h1>
          <p>未检测到有效会话</p>
          <button type="button" class="btn btn-primary" id="btn-reload-access">重试</button>
        </section>
      </main>
    `;
  }

  return `
    <main class="auth-screen">
      <section class="auth-card" aria-labelledby="login-title">
        <h1 id="login-title">银行结售汇价格监控</h1>
        <form id="login-form" class="form-stack" method="post" novalidate>
          <div class="field">
            <label for="admin-password">管理密码 <span aria-hidden="true">*</span></label>
            <div class="password-wrap">
              <input
                id="admin-password"
                name="password"
                type="password"
                autocomplete="current-password"
                required
                autofocus
              />
              <button
                type="button"
                id="toggle-login-pwd"
                class="btn"
                aria-pressed="false"
                aria-label="显示密码"
              >显示</button>
            </div>
            <span id="login-error" class="field-error" role="alert"></span>
          </div>
          <button type="submit" class="btn btn-primary" id="login-submit">进入看板</button>
        </form>
      </section>
    </main>
  `;
}

function renderStatusStrip(): string {
  const items = state.sources
    .map((src) => {
      const meta = BANKS[src.bank];
      const dotClass =
        src.status === "ok"
          ? "status-dot-ok"
          : src.status === "error"
            ? "status-dot-error"
            : "";
      const detail =
        src.status === "ok"
          ? `${src.lastPublishedAt || "—"} · ${src.rowCount} 币种`
          : src.status === "error"
            ? `异常：${src.lastError || "抓取失败"}`
            : "尚未抓取";
      return `
        <span class="status-item">
          <span class="status-dot ${dotClass}" aria-hidden="true"></span>
          <strong>${escapeHtml(meta.shortName)}</strong>
          <span class="num">${escapeHtml(detail)}</span>
        </span>
      `;
    })
    .join("");
  return `<div class="status-strip" aria-label="数据源状态">${items}</div>`;
}

function renderLow30DayStrip(): string {
  const opportunities: Array<{
    bank: BankCode;
    currency: string;
    spotSell: number;
    pctAboveLow: number;
    isAtLow: boolean;
  }> = [];

  for (const currency of DEFAULT_CURRENCIES) {
    let bestForCurrency: (typeof opportunities)[number] | null = null;
    for (const bankMeta of BANK_LIST) {
      const q = findQuote(bankMeta.code, currency);
      if (!q?.spotSell) continue;
      const status = compute30DayLowStatus(
        q.spotSell,
        findStats30d(bankMeta.code, currency),
      );
      if (!status.isNear30dLow || status.pctAboveLow === null) continue;
      if (
        !bestForCurrency ||
        q.spotSell < bestForCurrency.spotSell
      ) {
        bestForCurrency = {
          bank: bankMeta.code,
          currency,
          spotSell: q.spotSell,
          pctAboveLow: status.pctAboveLow,
          isAtLow: status.isAt30dLow,
        };
      }
    }
    if (bestForCurrency) opportunities.push(bestForCurrency);
  }

  const maxSamples = state.stats30d.reduce(
    (max, s) => Math.max(max, s.sampleCount),
    0,
  );

  if (opportunities.length > 0) {
    return `
      <section class="low30-strip" aria-label="30天购汇低点提示">
        <div class="low30-head">
          <span class="low30-title">↓ 30天低点提示</span>
          <div class="low30-pills">
            ${opportunities
              .map((o) => {
                const dec = getDecimalsForCurrency(o.currency, state.unitDivisor);
                const val = formatRateFixed(o.spotSell, state.unitDivisor, dec);
                const suffix = o.isAtLow
                  ? "触及30日低点"
                  : `距低点 +${o.pctAboveLow.toFixed(2)}%`;
                return `
                  <button type="button" class="low30-pill" data-select-currency="${escapeHtml(o.currency)}">
                    <strong>${escapeHtml(o.currency)}</strong>
                    <span>${escapeHtml(BANKS[o.bank].shortName)}</span>
                    <span class="num">${val}</span>
                    <span class="tag tag-positive">${suffix}</span>
                  </button>
                `;
              })
              .join("")}
          </div>
        </div>
        <button type="button" class="btn btn-sm" id="btn-quick-low30-rule">设 30 天低点提醒</button>
      </section>
    `;
  }

  const hintText = maxSamples < 2 ? "样本累积中" : "暂无低点币种";

  return `
    <section class="low30-strip low30-strip-muted" aria-label="30天低点状态">
      <div class="low30-head">
        <span>30天低点</span>
        <span class="field-hint">${hintText}</span>
      </div>
      <button type="button" class="btn btn-sm" id="btn-quick-low30-rule">设低点提醒</button>
    </section>
  `;
}

function renderCompareTableRows(): string {
  const currencies = getAvailableCurrencies();
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = currencies.filter((code) => {
    if (!q) return true;
    return (
      code.toLowerCase().includes(q) ||
      getCurrencyName(code).toLowerCase().includes(q)
    );
  });

  if (state.compareMode === "spread") {
    return filtered
      .map((code) => {
        const boc = findQuote("boc", code);
        const cib = findQuote("cib", code);
        const cibG = findQuote("cib_global", code);
        const list = [boc, cib, cibG].filter((x): x is FxRateRecord => Boolean(x));
        if (list.length === 0) return "";

        const spBoc = boc ? calculateSpreadMetrics(boc) : null;
        const spCib = cib ? calculateSpreadMetrics(cib) : null;
        const spGlobal = cibG ? calculateSpreadMetrics(cibG) : null;
        const validSpreads = [spBoc, spCib, spGlobal]
          .map((s) => s?.spreadPct)
          .filter((v): v is number => typeof v === "number");
        const bestSpreadPct = validSpreads.length ? Math.min(...validSpreads) : null;

        const fmtSpread = (m: ReturnType<typeof calculateSpreadMetrics>) => {
          if (!m) return "—";
          const isBest = bestSpreadPct !== null && m.spreadPct === bestSpreadPct;
          return `<span class="num ${isBest ? "best-cell" : ""}">${m.spreadPct.toFixed(2)}%</span> <span class="field-hint num">(${m.spreadBps.toFixed(0)}bp)</span>`;
        };

        const bestQuote = findBestSpotSellQuote(code) ?? list[0];
        const low30 = compute30DayLowStatus(
          bestQuote.spotSell,
          findStats30d(bestQuote.bank, code),
        );
        const lowCell = low30.hasEnoughHistory
          ? low30.isAt30dLow
            ? `<span class="tag tag-positive">↓ 30日低点</span>`
            : `<span class="num">+${low30.pctAboveLow!.toFixed(2)}%</span>`
          : `<span class="field-hint">累积中</span>`;

        const parityRef = selectParityReference(code, state.referenceRates);
        let parityDevCell = `<span class="field-hint">—</span>`;
        if (
          parityRef &&
          parityRef.rate > 0 &&
          bestQuote.spotSell !== null &&
          bestQuote.unit > 0
        ) {
          const sellPer100 = (bestQuote.spotSell / bestQuote.unit) * 100;
          const parityPer100 = (parityRef.rate / parityRef.unit) * 100;
          const devPct = ((sellPer100 - parityPer100) / parityPer100) * 100;
          parityDevCell = `<span class="num ${devPct <= 0 ? "best-cell" : ""}">${devPct >= 0 ? "+" : ""}${devPct.toFixed(2)}%</span>`;
        }

        const oneWayMin = [spBoc, spCib, spGlobal]
          .map((s) => s?.oneWayCostPer10k)
          .filter((v): v is number => typeof v === "number");
        const lowestCost = oneWayMin.length ? Math.min(...oneWayMin) : null;

        return `
          <tr>
            <th scope="row">
              <button type="button" class="table-link" data-select-currency="${escapeHtml(code)}">
                <span class="num">${escapeHtml(code)}</span>
                <span class="table-link-name">${escapeHtml(getCurrencyName(code))}</span>
              </button>
            </th>
            <td class="col-num" data-label="中行点差">${fmtSpread(spBoc)}</td>
            <td class="col-num" data-label="兴业点差">${fmtSpread(spCib)}</td>
            <td class="col-num" data-label="兴业寰宇点差">${fmtSpread(spGlobal)}</td>
            <td class="col-num" data-label="最优购汇 vs 中间价">${parityDevCell}</td>
            <td class="col-num" data-label="单边 / 万外币">${lowestCost !== null ? `<span class="num">¥${lowestCost.toFixed(2)}</span>` : "—"}</td>
            <td class="col-num" data-label="距30日低点">${lowCell}</td>
          </tr>
        `;
      })
      .filter(Boolean)
      .join("");
  }

  return filtered
    .map((code) => {
      const boc = findQuote("boc", code);
      const cib = findQuote("cib", code);
      const cibG = findQuote("cib_global", code);
      if (!boc && !cib && !cibG) return "";

      const dec = getDecimalsForCurrency(code, state.unitDivisor);
      const buys = [boc?.spotBuy, cib?.spotBuy, cibG?.spotBuy].filter(
        (v): v is number => typeof v === "number",
      );
      const sells = [boc?.spotSell, cib?.spotSell, cibG?.spotSell].filter(
        (v): v is number => typeof v === "number",
      );
      const maxBuy = buys.length ? Math.max(...buys) : null;
      const minSell = sells.length ? Math.min(...sells) : null;

      const cellVal = (
        quote: FxRateRecord | undefined,
        field: "spotBuy" | "spotSell",
        best: number | null,
      ) => {
        const val = quote?.[field] ?? null;
        const isBest = val !== null && val === best;
        return `<span class="num ${isBest ? "best-cell" : ""}">${formatRateFixed(val, state.unitDivisor, dec)}</span>`;
      };

      return `
        <tr>
          <th scope="row">
            <button type="button" class="table-link" data-select-currency="${escapeHtml(code)}">
              <span class="num">${escapeHtml(code)}</span>
              <span class="table-link-name">${escapeHtml(getCurrencyName(code))}</span>
            </button>
          </th>
          <td class="col-num" data-label="中行 汇买">${cellVal(boc, "spotBuy", maxBuy)}</td>
          <td class="col-num" data-label="中行 汇卖">${cellVal(boc, "spotSell", minSell)}</td>
          <td class="col-num" data-label="兴业 汇买">${cellVal(cib, "spotBuy", maxBuy)}</td>
          <td class="col-num" data-label="兴业 汇卖">${cellVal(cib, "spotSell", minSell)}</td>
          <td class="col-num" data-label="兴业寰宇 汇买">${cellVal(cibG, "spotBuy", maxBuy)}</td>
          <td class="col-num" data-label="兴业寰宇 汇卖">${cellVal(cibG, "spotSell", minSell)}</td>
        </tr>
      `;
    })
    .filter(Boolean)
    .join("");
}

function renderSpreadWorkbenchBody(selCode: string, dec: number): string {
  const quotes = BANK_LIST.map((b) => findQuote(b.code, selCode)).filter(
    (q): q is FxRateRecord => Boolean(q),
  );
  if (quotes.length === 0) {
    return `<div class="empty-state">暂无该币种牌价数据</div>`;
  }

  const parityRef = selectParityReference(selCode, state.referenceRates);
  const spreadStatsMap = new Map(
    state.spreadStats30d.map((s) => [`${s.bank}:${s.currency}`, s]),
  );

  const cmp = compareChannelExecutions({
    quotes,
    direction: state.execDirection,
    instrument: state.execInstrument,
    foreignAmount: state.execAmount,
    parityRef,
    spreadStatsMap,
  });

  if (cmp.rows.length === 0) {
    return `<div class="empty-state">当前口径暂无可用牌价</div>`;
  }

  const isBuyFx = state.execDirection === "buy_fx";
  const isCashSell =
    state.execDirection === "sell_fx" && state.execInstrument === "cash";
  const useParity = state.execBenchmark === "parity";

  const parityLabel =
    parityRef?.source === "cfets_parity" ? "央行中间价" : "中行折算价";
  const parityValStr = parityRef
    ? formatRateFixed(
        (parityRef.rate / parityRef.unit) * 100,
        state.unitDivisor,
        dec,
      )
    : "—";
  const marketMidStr = formatRateFixed(cmp.marketMid, state.unitDivisor, dec);

  let midVsParityText = "";
  if (parityRef && parityRef.rate > 0 && cmp.marketMid !== null) {
    const parityPer100 = (parityRef.rate / parityRef.unit) * 100;
    const driftPct = ((cmp.marketMid - parityPer100) / parityPer100) * 100;
    midVsParityText = `${driftPct >= 0 ? "+" : ""}${driftPct.toFixed(2)}%`;
  }

  const benchmarkStripHtml = `
    <div class="benchmark-strip" aria-label="基准汇率汇总">
      <div class="benchmark-item">
        <span class="benchmark-label">${parityLabel}${parityRef ? ` <span class="num">${escapeHtml(parityRef.rateDate)}</span>` : ""}</span>
        <strong class="benchmark-val num">${parityValStr}</strong>
      </div>
      <div class="benchmark-item">
        <span class="benchmark-label">市场中值</span>
        <strong class="benchmark-val num">${marketMidStr}</strong>
        ${midVsParityText ? `<span class="field-hint num">较中间价 ${midVsParityText}</span>` : ""}
      </div>
      <div class="benchmark-item">
        <span class="benchmark-label">跨行最优合成点差</span>
        <strong class="benchmark-val num">${cmp.syntheticSpreadBps !== null ? `${cmp.syntheticSpreadBps.toFixed(0)} bp` : "—"}</strong>
      </div>
    </div>
  `;

  const rateColTitle = isBuyFx ? "购汇牌价" : "结汇牌价";
  const benchColTitle = useParity ? `相对${parityLabel}` : "相对市场中值";
  const diagColTitle = isCashSell ? "现钞损耗" : "报价偏斜";
  const totalColTitle = isBuyFx ? "实付人民币" : "实得人民币";
  const saveColTitle = isBuyFx ? "较最差省" : "较最差多得";

  const rowsHtml = cmp.rows
    .map((row) => {
      const rateDisplay = formatRateFixed(
        row.offeredRatePer100,
        state.unitDivisor,
        dec,
      );

      // Spread column with compact relative bar
      const spreadCell =
        row.spreadPct !== null && row.spreadBps !== null
          ? `
            <div class="spread-bar-cell">
              <div class="num">
                <strong>${row.spreadPct.toFixed(2)}%</strong>
                <span class="field-hint"> · ${row.spreadBps.toFixed(0)}bp</span>
              </div>
              <div class="spread-bar-track" aria-hidden="true">
                <div class="spread-bar-fill ${row.isLowestSpread ? "spread-bar-fill-best" : ""}" style="inline-size:${row.relativeSpreadWidthPct}%"></div>
              </div>
            </div>
          `
          : `<span class="field-hint">—</span>`;

      // Benchmark delta column (Parity vs Market Mid)
      let benchCell = `<span class="field-hint">—</span>`;
      if (useParity) {
        if (
          row.deviationVsParityPct !== null &&
          row.deviationVsParityBps !== null &&
          row.diffVsParityRmb !== null
        ) {
          const favorable = isBuyFx
            ? row.deviationVsParityPct <= 0
            : row.deviationVsParityPct >= 0;
          const pctSign = row.deviationVsParityPct >= 0 ? "+" : "";
          const rmbSign = row.diffVsParityRmb >= 0 ? "+" : "-";
          benchCell = `
            <div class="num ${favorable ? "best-cell" : ""}">${pctSign}${row.deviationVsParityPct.toFixed(2)}%</div>
            <div class="field-hint num">${rmbSign}${formatRmb(Math.abs(row.diffVsParityRmb))}</div>
          `;
        }
      } else if (
        row.markupVsMarketMidBps !== null &&
        row.costVsMarketMidRmb !== null
      ) {
        const bpsSign = row.markupVsMarketMidBps >= 0 ? "+" : "";
        const favorable = row.markupVsMarketMidBps <= 0;
        benchCell = `
          <div class="num ${favorable ? "best-cell" : ""}">${bpsSign}${row.markupVsMarketMidBps.toFixed(0)} bp</div>
          <div class="field-hint num">${row.costVsMarketMidRmb >= 0 ? "" : "-"}${formatRmb(Math.abs(row.costVsMarketMidRmb))}</div>
        `;
      }

      // Diagnostic column: Cash penalty (sell_fx + cash) or Quote skew
      let diagCell = `<span class="field-hint">—</span>`;
      if (isCashSell) {
        if (row.cashBuyPenaltyPct !== null) {
          const warn = row.cashBuyPenaltyPct >= 1;
          diagCell =
            row.cashBuyPenaltyPct === 0
              ? `<span class="num best-cell">0.00%</span>`
              : `<span class="num ${warn ? "warn-cell" : ""}">-${row.cashBuyPenaltyPct.toFixed(2)}%</span>`;
        }
      } else if (row.quoteSkewBps !== null) {
        const sign = row.quoteSkewBps >= 0 ? "+" : "";
        diagCell = `<span class="num">${sign}${row.quoteSkewBps.toFixed(1)} bp</span>`;
      }

      // 30-day spread regime column
      let regimeCell = `<span class="field-hint">—</span>`;
      if (
        row.spreadRegime.regime !== "insufficient" &&
        row.spreadRegime.percentileRank !== null
      ) {
        const badge =
          row.spreadRegime.regime === "wide"
            ? ` <span class="tag tag-warning">走阔</span>`
            : row.spreadRegime.regime === "narrow"
              ? ` <span class="tag tag-positive">收窄</span>`
              : "";
        let sessionHint = "";
        if (
          row.spreadRegime.weekdayAvgSpreadBps !== null &&
          row.spreadRegime.weekendAvgSpreadBps !== null &&
          Math.abs(
            row.spreadRegime.weekendAvgSpreadBps -
              row.spreadRegime.weekdayAvgSpreadBps,
          ) >= 2
        ) {
          sessionHint = `<div class="field-hint num">平日 ${row.spreadRegime.weekdayAvgSpreadBps.toFixed(0)} / 周末 ${row.spreadRegime.weekendAvgSpreadBps.toFixed(0)}bp</div>`;
        }
        regimeCell = `
          <div><span class="num">P${row.spreadRegime.percentileRank}</span>${badge}</div>
          ${sessionHint}
        `;
      }

      const savingsText =
        row.savingsVsWorstRmb > 0
          ? `+${formatRmb(row.savingsVsWorstRmb)}`
          : "基准";

      return `
        <tr>
          <th scope="row">
            <div class="spread-bank">
              <span>${escapeHtml(BANKS[row.bank].name)}</span>
              ${row.isBestExecution ? `<span class="tag tag-positive">最优</span>` : ""}
              ${!row.isBestExecution && row.isLowestSpread ? `<span class="tag">点差最低</span>` : ""}
            </div>
          </th>
          <td class="col-num num ${row.isBestExecution ? "best-cell" : ""}" data-label="${rateColTitle}">${rateDisplay}</td>
          <td data-label="买卖点差">${spreadCell}</td>
          <td class="col-num" data-label="${benchColTitle}">${benchCell}</td>
          <td class="col-num" data-label="${diagColTitle}">${diagCell}</td>
          <td class="col-num num ${row.isBestExecution ? "best-cell" : ""}" data-label="${totalColTitle}">${formatRmb(row.rmbAmount)}</td>
          <td class="col-num num ${row.isBestExecution && row.savingsVsWorstRmb > 0 ? "best-cell" : ""}" data-label="${saveColTitle}">${savingsText}</td>
          <td class="col-num" data-label="30日点差分位">${regimeCell}</td>
        </tr>
      `;
    })
    .join("");

  return `
    ${benchmarkStripHtml}
    <div tabindex="0" role="region" aria-labelledby="workbench-table-caption" class="table-wrapper">
      <table class="data-table workbench-table">
        <caption id="workbench-table-caption">${escapeHtml(selCode)} 渠道点差与基准比较表</caption>
        <thead>
          <tr>
            <th scope="col">渠道</th>
            <th scope="col" class="col-num">${rateColTitle}</th>
            <th scope="col">买卖点差</th>
            <th scope="col" class="col-num">${benchColTitle}</th>
            <th scope="col" class="col-num">${diagColTitle}</th>
            <th scope="col" class="col-num">${totalColTitle}</th>
            <th scope="col" class="col-num">${saveColTitle}</th>
            <th scope="col" class="col-num">30日点差分位</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
  `;
}

function renderDashboard(): string {
  const unitLabel = state.unitDivisor === 1 ? "每 100 外币" : "每 1 外币";
  const selCode = state.selectedCurrency;
  const selName = getCurrencyName(selCode);
  const dec = getDecimalsForCurrency(selCode, state.unitDivisor);

  const selectedQuotes = BANK_LIST.map((b) => ({
    meta: b,
    quote: findQuote(b.code, selCode),
    stats: findStats30d(b.code, selCode),
  }));

  const validSpotBuys = selectedQuotes
    .map((x) => x.quote?.spotBuy)
    .filter((v): v is number => typeof v === "number");
  const validSpotSells = selectedQuotes
    .map((x) => x.quote?.spotSell)
    .filter((v): v is number => typeof v === "number");
  const bestSpotBuy = validSpotBuys.length ? Math.max(...validSpotBuys) : null;
  const bestSpotSell = validSpotSells.length ? Math.min(...validSpotSells) : null;

  const matrixHtml = selectedQuotes
    .map(({ meta, quote, stats }) => {
      const isBestBuy =
        bestSpotBuy !== null && quote?.spotBuy === bestSpotBuy;
      const isBestSell =
        bestSpotSell !== null && quote?.spotSell === bestSpotSell;
      const low30 = compute30DayLowStatus(quote?.spotSell, stats);
      const spread = quote ? calculateSpreadMetrics(quote) : null;

      let low30Label = "近30日样本累积中";
      if (low30.hasEnoughHistory && low30.pctAboveLow !== null) {
        low30Label = low30.isAt30dLow
          ? "↓ 触及 30 天购汇低点"
          : `距 30 日低点 +${low30.pctAboveLow.toFixed(2)}%`;
      }

      const rangeBarHtml =
        low30.minSpotSell !== null && low30.maxSpotSell !== null
          ? `
            <div class="range30-box">
              <div class="range30-meta">
                <span>30日购汇区间</span>
                <span class="${low30.isAt30dLow ? "best-cell" : ""} num">${escapeHtml(low30Label)}</span>
              </div>
              <div class="range30-track" aria-hidden="true">
                <span class="range30-dot ${low30.isAt30dLow ? "range30-dot-low" : ""}" style="inset-inline-start:${low30.rangePositionPct ?? 0}%"></span>
              </div>
              <div class="range30-bounds num">
                <span>低 ${formatRateFixed(low30.minSpotSell, state.unitDivisor, dec)}</span>
                <span>高 ${formatRateFixed(low30.maxSpotSell, state.unitDivisor, dec)}</span>
              </div>
            </div>
          `
          : "";

      return `
        <article class="quote-col">
          <div class="quote-col-head">
            <h3 class="quote-bank-name">${escapeHtml(meta.name)}</h3>
            ${
              spread
                ? `<span class="tag num">点差 ${spread.spreadPct.toFixed(2)}%</span>`
                : `<span class="tag">${escapeHtml(meta.shortName)}</span>`
            }
          </div>

          <div class="quote-pair">
            <div class="rate-block">
              <span class="rate-label">
                <span>现汇买入 · 结汇</span>
                ${isBestBuy ? `<span class="tag tag-positive">最高</span>` : ""}
              </span>
              <span class="rate-figure num ${isBestBuy ? "rate-figure-best" : ""}">${formatRateFixed(quote?.spotBuy, state.unitDivisor, dec)}</span>
              <span class="rate-sub">现钞买 <span class="num">${formatRateFixed(quote?.cashBuy, state.unitDivisor, dec)}</span></span>
            </div>

            <div class="rate-block">
              <span class="rate-label">
                <span>现汇卖出 · 购汇</span>
                ${isBestSell ? `<span class="tag tag-positive">最低</span>` : ""}
              </span>
              <span class="rate-figure num ${isBestSell ? "rate-figure-best" : ""}">${formatRateFixed(quote?.spotSell, state.unitDivisor, dec)}</span>
              <span class="rate-sub">现钞卖 <span class="num">${formatRateFixed(quote?.cashSell, state.unitDivisor, dec)}</span></span>
            </div>
          </div>

          ${rangeBarHtml}
        </article>
      `;
    })
    .join("");

  // Interactive Spread & Benchmark Workbench
  const hasSelectedQuotes = selectedQuotes.some((x) => Boolean(x.quote));
  const spreadSectionHtml = hasSelectedQuotes
    ? `
      <section class="section" aria-labelledby="spread-title">
        <div class="section-header">
          <h2 id="spread-title">${escapeHtml(selName)} (${escapeHtml(selCode)}) 点差与基准</h2>
          <div class="workbench-toolbar" role="toolbar" focusgroup="toolbar wrap" aria-label="点差比较筛选">
            <div class="segmented" role="group" aria-label="交易方向">
              <button type="button" data-exec-dir="buy_fx" aria-pressed="${state.execDirection === "buy_fx"}">购汇</button>
              <button type="button" data-exec-dir="sell_fx" aria-pressed="${state.execDirection === "sell_fx"}">结汇</button>
            </div>
            <div class="segmented" role="group" aria-label="钞汇口径">
              <button type="button" data-exec-inst="spot" aria-pressed="${state.execInstrument === "spot"}">现汇</button>
              <button type="button" data-exec-inst="cash" aria-pressed="${state.execInstrument === "cash"}">现钞</button>
            </div>
            <div class="segmented" role="group" aria-label="对比基准">
              <button type="button" data-exec-bench="parity" aria-pressed="${state.execBenchmark === "parity"}">央行中间价</button>
              <button type="button" data-exec-bench="market_mid" aria-pressed="${state.execBenchmark === "market_mid"}">市场中值</button>
            </div>
            <label class="amount-box">
              <span class="visually-hidden">换汇金额</span>
              <input
                id="exec-amount"
                class="amount-input num"
                type="text"
                inputmode="decimal"
                value="${escapeHtml(state.execAmountText)}"
                aria-label="换汇金额（${escapeHtml(selCode)}）"
              />
              <span class="amount-unit num">${escapeHtml(selCode)}</span>
            </label>
          </div>
        </div>
        <div id="spread-workbench-body">${renderSpreadWorkbenchBody(selCode, dec)}</div>
      </section>
    `
    : "";

  // Chart v2 summary + SVG
  const chartStats = findStats30d(state.chartBank, selCode);
  const chartSpreadStats = findSpreadStats30d(state.chartBank, selCode);
  const chartQuote = findQuote(state.chartBank, selCode);
  const chartSpread = chartQuote ? calculateSpreadMetrics(chartQuote) : null;
  const chartParityRef = selectParityReference(selCode, state.referenceRates);
  const matchingRulesForChart = state.rules.filter(
    (r) => r.bank === state.chartBank && r.currency === selCode,
  );
  const renderedChart = renderHistoryChart({
    history: state.history,
    referenceHistory: state.referenceHistory,
    rules: matchingRulesForChart,
    min30dSell: chartStats?.minSpotSell ?? null,
    spreadStats: chartSpreadStats ?? null,
    mode: state.chartMode,
    unitDivisor: state.unitDivisor,
    decimals: dec,
  });
  activeChartBinder = renderedChart.bind;

  const compareRows = renderCompareTableRows();

  return `
    ${renderLow30DayStrip()}

    <section class="section" aria-labelledby="focus-currency-title">
      <div class="section-header">
        <h2 id="focus-currency-title">${escapeHtml(selName)} (${escapeHtml(selCode)})</h2>
        <div class="segmented" role="group" aria-label="计价单位切换">
          <button type="button" data-unit="1" aria-pressed="${state.unitDivisor === 1}">每 100 外币</button>
          <button type="button" data-unit="100" aria-pressed="${state.unitDivisor === 100}">每 1 外币</button>
        </div>
      </div>

      <div class="currency-strip">
        <div class="chip-row" role="group" aria-label="常用币种快速切换">
          ${DEFAULT_CURRENCIES.map(
            (code) => `
              <button
                type="button"
                class="chip"
                data-select-currency="${code}"
                aria-pressed="${selCode === code}"
              >${code} ${escapeHtml(getCurrencyName(code))}</button>
            `,
          ).join("")}
        </div>
      </div>

      <div class="quote-matrix">${matrixHtml}</div>
    </section>

    ${spreadSectionHtml}

    <section class="section" aria-labelledby="chart-title">
      <div class="section-header">
        <h2 id="chart-title">${escapeHtml(BANKS[state.chartBank].name)} · ${escapeHtml(selCode)}</h2>
        <div class="chart-controls" role="toolbar" focusgroup="toolbar wrap" aria-label="走势图控制">
          <div class="segmented" role="group" aria-label="走势图指标">
            <button type="button" data-chart-mode="rates" aria-pressed="${state.chartMode === "rates"}">牌价</button>
            <button type="button" data-chart-mode="spread" aria-pressed="${state.chartMode === "spread"}">点差 bp</button>
            <button type="button" data-chart-mode="parity_dev" aria-pressed="${state.chartMode === "parity_dev"}">中间价偏离</button>
          </div>
          <div class="segmented" role="group" aria-label="走势图银行切换">
            ${BANK_LIST.map(
              (b) => `
                <button type="button" data-chart-bank="${b.code}" aria-pressed="${state.chartBank === b.code}">
                  ${escapeHtml(b.shortName)}
                </button>
              `,
            ).join("")}
          </div>
          <div class="segmented" role="group" aria-label="走势图时间范围">
            ${(["24h", "7d", "30d", "90d"] as const)
              .map(
                (r) => `
                  <button type="button" data-chart-range="${r}" aria-pressed="${state.chartRange === r}">
                    ${r.toUpperCase()}
                  </button>
                `,
              )
              .join("")}
          </div>
        </div>
      </div>

      <div class="section-body">
        <div class="chart-summary">
          <div class="chart-stat">
            <span class="chart-stat-label">最新汇卖</span>
            <span class="chart-stat-val num">${formatRateFixed(chartQuote?.spotSell, state.unitDivisor, dec)}</span>
          </div>
          <div class="chart-stat">
            <span class="chart-stat-label">${chartParityRef?.source === "cfets_parity" ? "央行中间价" : "中行折算价"}</span>
            <span class="chart-stat-val num">${chartParityRef ? formatRateFixed((chartParityRef.rate / chartParityRef.unit) * 100, state.unitDivisor, dec) : "—"}</span>
          </div>
          <div class="chart-stat">
            <span class="chart-stat-label">30日最低</span>
            <span class="chart-stat-val num best-cell">${formatRateFixed(chartStats?.minSpotSell, state.unitDivisor, dec)}</span>
          </div>
          <div class="chart-stat">
            <span class="chart-stat-label">30日最高</span>
            <span class="chart-stat-val num">${formatRateFixed(chartStats?.maxSpotSell, state.unitDivisor, dec)}</span>
          </div>
          <div class="chart-stat">
            <span class="chart-stat-label">买卖点差</span>
            <span class="chart-stat-val num">${chartSpread ? `${formatRateFixed(chartSpread.bidAskSpread, state.unitDivisor, dec)} (${chartSpread.spreadPct.toFixed(2)}%)` : "—"}</span>
          </div>
        </div>
        <div class="chart-container" id="chart-container">${renderedChart.html}</div>
      </div>
    </section>

    <section class="section" aria-labelledby="compare-heading">
      <div class="section-header">
        <h2 id="compare-heading">全币种对比</h2>
        <div class="table-toolbar">
          <div class="segmented" role="group" aria-label="比价表视图切换">
            <button type="button" data-compare-mode="rates" aria-pressed="${state.compareMode === "rates"}">牌价对比</button>
            <button type="button" data-compare-mode="spread" aria-pressed="${state.compareMode === "spread"}">点差 & 中间价</button>
          </div>
          <search>
            <label for="currency-filter" class="visually-hidden">筛选币种</label>
            <input
              id="currency-filter"
              class="search-input"
              type="search"
              placeholder="筛选币种（如 USD、日元）"
              value="${escapeHtml(state.searchQuery)}"
              autocorrect="off"
              autocapitalize="none"
              spellcheck="false"
            />
          </search>
        </div>
      </div>
      ${
        state.rates.length > 0
          ? `
        <div tabindex="0" role="region" aria-labelledby="compare-table-caption" class="table-wrapper">
          <table class="data-table">
            <caption id="compare-table-caption">全币种三渠道对比表（${unitLabel}）</caption>
            <thead>
              ${
                state.compareMode === "spread"
                  ? `<tr>
                      <th scope="col">币种</th>
                      <th scope="col" class="col-num">中行点差</th>
                      <th scope="col" class="col-num">兴业点差</th>
                      <th scope="col" class="col-num">兴业寰宇点差</th>
                      <th scope="col" class="col-num">最优购汇 vs 中间价</th>
                      <th scope="col" class="col-num">单边 / 万外币</th>
                      <th scope="col" class="col-num">距30日低点</th>
                    </tr>`
                  : `<tr>
                      <th scope="col">币种</th>
                      <th scope="col" class="col-num">中行 汇买</th>
                      <th scope="col" class="col-num">中行 汇卖</th>
                      <th scope="col" class="col-num">兴业 汇买</th>
                      <th scope="col" class="col-num">兴业 汇卖</th>
                      <th scope="col" class="col-num">兴业寰宇 汇买</th>
                      <th scope="col" class="col-num">兴业寰宇 汇卖</th>
                    </tr>`
              }
            </thead>
            <tbody id="compare-tbody">${
              compareRows ||
              `<tr><td colspan="7" class="empty-state">未找到匹配币种</td></tr>`
            }</tbody>
          </table>
        </div>
      `
          : `<div class="empty-state">暂无牌价数据</div>`
      }
    </section>
  `;
}

function renderRulesPage(): string {
  const channelMap = new Map(state.channels.map((c) => [c.id, c]));

  const rowsHtml = state.rules
    .map((rule) => {
      const boundNames = rule.channelIds
        .map((id) => channelMap.get(id)?.name)
        .filter(Boolean)
        .join("、");

      const quietText =
        rule.quietStart && rule.quietEnd
          ? `${rule.quietStart}–${rule.quietEnd}`
          : "全天";

      const thresholdSuffix =
        rule.operator === "low_30d" ||
        rule.operator === "pct_up" ||
        rule.operator === "pct_down"
          ? "%"
          : "";

      return `
        <tr>
          <th scope="row">
            <div>${escapeHtml(rule.name)}</div>
            <div class="field-hint">${escapeHtml(BANKS[rule.bank].name)} · ${escapeHtml(rule.currency)}</div>
          </th>
          <td data-label="监控条件">
            <div>${escapeHtml(RATE_FIELD_LABELS[rule.rateField])}</div>
            <div class="num">${escapeHtml(OPERATOR_LABELS[rule.operator])} <strong>${rule.threshold}${thresholdSuffix}</strong></div>
          </td>
          <td data-label="策略">
            <div>${rule.triggerMode === "edge" ? "边缘穿越" : `冷却 ${rule.cooldownMinutes} 分钟`}${rule.dedupSamePrice !== false ? " · 同价去重" : ""}</div>
            <div class="field-hint">静默：${escapeHtml(quietText)}</div>
          </td>
          <td data-label="推送通道">
            ${boundNames ? escapeHtml(boundNames) : `<span class="tag tag-warning">未绑定</span>`}
          </td>
          <td data-label="状态 / 上次触发">
            <span class="tag ${rule.enabled ? "tag-positive" : ""}">
              ${rule.enabled ? "启用" : "已暂停"}
            </span>
            <div class="field-hint num">${formatIsoLocal(rule.lastTriggeredAt)}</div>
          </td>
          <td data-label="操作">
            <div class="action-group">
              <button type="button" class="btn btn-sm" data-toggle-rule="${escapeHtml(rule.id)}">
                ${rule.enabled ? "暂停" : "启用"}
              </button>
              <button type="button" class="btn btn-sm" data-edit-rule="${escapeHtml(rule.id)}">编辑</button>
              <button type="button" class="btn btn-sm btn-danger" data-delete-rule="${escapeHtml(rule.id)}">删除</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");

  return `
    <section class="section" aria-labelledby="rules-heading">
      <div class="section-header">
        <h2 id="rules-heading">监控规则</h2>
        <button type="button" class="btn btn-primary" id="btn-new-rule">+ 新增规则</button>
      </div>
      ${
        state.rules.length
          ? `
        <div tabindex="0" role="region" aria-labelledby="rules-table-caption" class="table-wrapper">
          <table class="data-table">
            <caption id="rules-table-caption">监控规则列表</caption>
            <thead>
              <tr>
                <th scope="col">规则</th>
                <th scope="col">条件</th>
                <th scope="col">策略</th>
                <th scope="col">通道</th>
                <th scope="col">状态</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      `
          : `<div class="empty-state">暂无监控规则</div>`
      }
    </section>
  `;
}

function renderChannelsPage(): string {
  const rowsHtml = state.channels
    .map((ch) => {
      let summary = "";
      if (ch.type === "bark") {
        const cfg = ch.config as BarkChannelConfig;
        summary = `${cfg.serverUrl} · ${cfg.group || "FX-Monitor"}`;
      } else if (ch.type === "notify_hub") {
        const cfg = ch.config as NotifyHubChannelConfig;
        const target =
          cfg.mode === "http" && cfg.serverUrl
            ? cfg.serverUrl
            : "Service Binding";
        summary = `${target} · ${cfg.topic}`;
      } else {
        const cfg = ch.config as SmtpChannelConfig;
        summary = `${cfg.host}:${cfg.port} → ${cfg.to.join(", ")}`;
      }

      const typeLabel =
        ch.type === "bark"
          ? "Bark"
          : ch.type === "notify_hub"
            ? "notify-hub"
            : "SMTP";

      const testTag =
        ch.lastTestStatus === "ok"
          ? `<span class="tag tag-positive">测试通过</span>`
          : ch.lastTestStatus === "error"
            ? `<span class="tag tag-negative">测试失败</span>`
            : `<span class="tag">未测试</span>`;

      const isTesting = state.testingChannelId === ch.id;

      return `
        <tr>
          <th scope="row">
            <div>${escapeHtml(ch.name)}</div>
            <span class="tag">${typeLabel}</span>
          </th>
          <td data-label="配置">
            <div class="num break-anywhere">${escapeHtml(summary)}</div>
          </td>
          <td data-label="状态">
            <div class="action-group">
              <span class="tag ${ch.enabled ? "tag-positive" : ""}">${ch.enabled ? "启用" : "停用"}</span>
              ${testTag}
            </div>
            ${ch.lastTestError ? `<div class="field-error">${escapeHtml(ch.lastTestError)}</div>` : ""}
          </td>
          <td data-label="操作">
            <div class="action-group">
              <button type="button" class="btn btn-sm" data-test-channel="${escapeHtml(ch.id)}" ${isTesting ? "disabled" : ""}>
                ${isTesting ? "发送中..." : "测试"}
              </button>
              <button type="button" class="btn btn-sm" data-edit-channel="${escapeHtml(ch.id)}">编辑</button>
              <button type="button" class="btn btn-sm btn-danger" data-delete-channel="${escapeHtml(ch.id)}">删除</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");

  return `
    <section class="section" aria-labelledby="channels-heading">
      <div class="section-header">
        <h2 id="channels-heading">推送通道</h2>
        <button type="button" class="btn btn-primary" id="btn-new-channel">+ 新增通道</button>
      </div>
      ${
        state.channels.length
          ? `
        <div tabindex="0" role="region" aria-labelledby="channels-table-caption" class="table-wrapper">
          <table class="data-table">
            <caption id="channels-table-caption">推送通道列表</caption>
            <thead>
              <tr>
                <th scope="col">名称</th>
                <th scope="col">目标</th>
                <th scope="col">状态</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      `
          : `<div class="empty-state">暂无推送通道</div>`
      }
    </section>
  `;
}

function renderLogsPage(): string {
  const rowsHtml = state.logs
    .map((log) => {
      const tag =
        log.status === "sent"
          ? `<span class="tag tag-positive">已发送</span>`
          : log.status === "skipped_quiet"
            ? `<span class="tag tag-warning">静默跳过</span>`
            : `<span class="tag tag-negative">发送失败</span>`;

      return `
        <tr>
          <th scope="row" class="num">${formatIsoLocal(log.createdAt)}</th>
          <td data-label="规则">${escapeHtml(log.ruleName)}</td>
          <td data-label="银行 / 币种">${escapeHtml(BANKS[log.bank].shortName)} · ${escapeHtml(log.currency)}</td>
          <td data-label="口径 / 数值">
            <div>${escapeHtml(RATE_FIELD_LABELS[log.rateField])}</div>
            <div class="num"><strong>${log.actualValue}</strong> / ${log.threshold}</div>
          </td>
          <td data-label="通道">${escapeHtml(log.channelName || "—")}</td>
          <td data-label="状态">
            ${tag}
            ${log.errorMessage ? `<div class="field-error">${escapeHtml(log.errorMessage)}</div>` : ""}
          </td>
        </tr>
      `;
    })
    .join("");

  return `
    <section class="section" aria-labelledby="logs-heading">
      <div class="section-header">
        <h2 id="logs-heading">告警日志</h2>
      </div>
      ${
        state.logs.length
          ? `
        <div tabindex="0" role="region" aria-labelledby="logs-table-caption" class="table-wrapper">
          <table class="data-table">
            <caption id="logs-table-caption">告警历史记录</caption>
            <thead>
              <tr>
                <th scope="col">时间</th>
                <th scope="col">规则</th>
                <th scope="col">银行 / 币种</th>
                <th scope="col">口径 / 数值</th>
                <th scope="col">通道</th>
                <th scope="col">状态</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      `
          : `<div class="empty-state">暂无告警记录</div>`
      }
    </section>
  `;
}

function renderApp(): void {
  const root = document.getElementById("app");
  if (!root) return;

  if (state.loading) {
    root.innerHTML = `<main class="auth-screen"><p class="field-hint">加载中...</p></main>`;
    return;
  }

  if (!state.auth || !state.auth.authenticated) {
    root.innerHTML = renderAuthScreen();
    bindAuthEvents();
    return;
  }

  const identityLabel =
    state.auth.method === "cloudflare_access"
      ? state.auth.email || "Access"
      : state.auth.method === "dev_bypass"
        ? "Dev"
        : "管理员";

  const content =
    state.page === "dashboard"
      ? renderDashboard()
      : state.page === "rules"
        ? renderRulesPage()
        : state.page === "channels"
          ? renderChannelsPage()
          : renderLogsPage();

  root.innerHTML = `
    <div class="shell">
      <header class="topbar">
        <div class="brand">
          <h1>银行结售汇价格监控</h1>
        </div>
        <div class="topbar-actions">
          <span class="identity-text">${escapeHtml(identityLabel)}</span>
          <button type="button" class="btn btn-primary" id="btn-refresh" ${state.refreshing ? "disabled" : ""}>
            ${state.refreshing ? "抓取中..." : "立即抓取"}
          </button>
          ${
            state.auth.method === "password_session"
              ? `<button type="button" class="btn btn-ghost" id="btn-logout">退出</button>`
              : ""
          }
        </div>
      </header>

      ${renderStatusStrip()}

      <nav class="nav-bar" aria-label="主导航">
        <button type="button" class="nav-btn" data-nav="dashboard" ${state.page === "dashboard" ? 'aria-current="page"' : ""}>实时看板</button>
        <button type="button" class="nav-btn" data-nav="rules" ${state.page === "rules" ? 'aria-current="page"' : ""}>监控规则<span class="nav-count num">${state.rules.length}</span></button>
        <button type="button" class="nav-btn" data-nav="channels" ${state.page === "channels" ? 'aria-current="page"' : ""}>推送通道<span class="nav-count num">${state.channels.length}</span></button>
        <button type="button" class="nav-btn" data-nav="logs" ${state.page === "logs" ? 'aria-current="page"' : ""}>告警日志</button>
      </nav>

      <main>${content}</main>
    </div>

    <dialog id="rule-dialog" closedby="any" aria-labelledby="rule-dialog-title">
      <div class="dialog-inner" id="rule-dialog-body"></div>
    </dialog>

    <dialog id="channel-dialog" closedby="any" aria-labelledby="channel-dialog-title">
      <div class="dialog-inner" id="channel-dialog-body"></div>
    </dialog>

    <dialog id="confirm-dialog" aria-labelledby="confirm-dialog-title">
      <div class="dialog-inner" id="confirm-dialog-body"></div>
    </dialog>
  `;

  bindAppEvents();
}

function bindAuthEvents(): void {
  document
    .getElementById("btn-reload-access")
    ?.addEventListener("click", () => window.location.reload());

  const pwdInput = document.getElementById(
    "admin-password",
  ) as HTMLInputElement | null;
  const toggleBtn = document.getElementById(
    "toggle-login-pwd",
  ) as HTMLButtonElement | null;
  toggleBtn?.addEventListener("click", () => {
    if (!pwdInput) return;
    const showing = pwdInput.type === "text";
    pwdInput.type = showing ? "password" : "text";
    toggleBtn.setAttribute("aria-pressed", String(!showing));
    toggleBtn.textContent = showing ? "显示" : "隐藏";
  });

  const form = document.getElementById("login-form") as HTMLFormElement | null;
  const errEl = document.getElementById("login-error");
  const submitBtn = document.getElementById(
    "login-submit",
  ) as HTMLButtonElement | null;

  pwdInput?.addEventListener("input", () => {
    if (errEl) errEl.textContent = "";
  });

  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!pwdInput?.value) {
      if (errEl) errEl.textContent = "请输入管理密码";
      pwdInput?.focus();
      return;
    }
    if (submitBtn) submitBtn.disabled = true;
    try {
      await api.login(pwdInput.value);
      state.auth = await api.getAuthMe();
      await loadAllData();
      renderApp();
      showToast("登录成功", "ok");
    } catch (err) {
      if (errEl) {
        errEl.textContent = err instanceof Error ? err.message : "登录失败";
      }
      pwdInput.focus();
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

function openConfirmDialog(
  title: string,
  message: string,
  onConfirm: () => Promise<void>,
): void {
  const dialog = document.getElementById(
    "confirm-dialog",
  ) as HTMLDialogElement | null;
  const body = document.getElementById("confirm-dialog-body");
  if (!dialog || !body) return;

  body.innerHTML = `
    <div class="dialog-header">
      <h1 id="confirm-dialog-title">${escapeHtml(title)}</h1>
    </div>
    <p>${escapeHtml(message)}</p>
    <form method="dialog" class="dialog-actions">
      <button type="submit" value="cancel" class="btn" autofocus>取消</button>
      <button type="submit" value="confirm" class="btn btn-danger">确认删除</button>
    </form>
  `;

  dialog.onclose = async () => {
    const val = dialog.returnValue;
    dialog.returnValue = "";
    if (val === "confirm") {
      await onConfirm();
    }
  };
  dialog.showModal();
}

function openRuleDialog(
  existing?: MonitorRule,
  preset?: { operator?: RuleOperator; name?: string; threshold?: number },
): void {
  const dialog = document.getElementById(
    "rule-dialog",
  ) as HTMLDialogElement | null;
  const body = document.getElementById("rule-dialog-body");
  if (!dialog || !body) return;

  const currencies = getAvailableCurrencies();
  const initialBank: BankCode = existing?.bank ?? state.chartBank;
  const initialCurrency = existing?.currency ?? state.selectedCurrency;
  const initialField: RateField = existing?.rateField ?? "spot_sell";
  const initialOp: RuleOperator =
    existing?.operator ?? preset?.operator ?? "lte";
  const initialMode: TriggerMode = existing?.triggerMode ?? "cooldown";
  const initialName = existing?.name ?? preset?.name ?? "";
  const initialThreshold =
    existing !== undefined
      ? String(existing.threshold)
      : preset?.threshold !== undefined
        ? String(preset.threshold)
        : "";
  const selectedChannelIds = new Set(
    existing?.channelIds ??
      state.channels.filter((c) => c.enabled).map((c) => c.id),
  );

  body.innerHTML = `
    <div class="dialog-header">
      <h1 id="rule-dialog-title">${existing ? "编辑监控规则" : "新增监控规则"}</h1>
      <button type="button" class="btn btn-ghost btn-sm" id="rule-close-x" aria-label="关闭弹窗">关闭</button>
    </div>
    <form id="rule-form" class="form-stack" method="post" novalidate>
      <div class="field">
        <label for="rule-name">规则名称 <span aria-hidden="true">*</span></label>
        <input id="rule-name" name="name" type="text" required maxlength="80" autofocus value="${escapeHtml(initialName)}" placeholder="兴业寰宇 USD 低点" />
      </div>

      <div class="form-grid">
        <div class="field">
          <label for="rule-bank">银行</label>
          <select id="rule-bank" name="bank">
            ${BANK_LIST.map((b) => `<option value="${b.code}" ${b.code === initialBank ? "selected" : ""}>${escapeHtml(b.name)}</option>`).join("")}
          </select>
        </div>
        <div class="field">
          <label for="rule-currency">币种</label>
          <select id="rule-currency" name="currency">
            ${currencies.map((c) => `<option value="${c}" ${c === initialCurrency ? "selected" : ""}>${c} · ${escapeHtml(getCurrencyName(c))}</option>`).join("")}
          </select>
        </div>
      </div>

      <div id="rule-live-ref" class="field-hint num"></div>

      <div class="form-grid">
        <div class="field">
          <label for="rule-field">牌价口径</label>
          <select id="rule-field" name="rateField">
            ${(Object.keys(RATE_FIELD_LABELS) as RateField[])
              .map(
                (f) =>
                  `<option value="${f}" ${f === initialField ? "selected" : ""}>${escapeHtml(RATE_FIELD_LABELS[f])}</option>`,
              )
              .join("")}
          </select>
        </div>
        <div class="field">
          <label for="rule-operator">触发条件</label>
          <select id="rule-operator" name="operator">
            ${(Object.keys(OPERATOR_LABELS) as RuleOperator[])
              .map(
                (op) =>
                  `<option value="${op}" ${op === initialOp ? "selected" : ""}>${escapeHtml(OPERATOR_LABELS[op])}</option>`,
              )
              .join("")}
          </select>
        </div>
      </div>

      <div class="form-grid">
        <div class="field">
          <label for="rule-threshold" id="rule-threshold-label">阈值 / 100 <span aria-hidden="true">*</span></label>
          <input id="rule-threshold" name="threshold" type="text" inputmode="decimal" required value="${escapeHtml(initialThreshold)}" placeholder="668.50" />
          <span class="field-hint" id="rule-threshold-hint" hidden></span>
        </div>
        <div class="field">
          <label for="rule-cooldown">冷却（分钟）</label>
          <input id="rule-cooldown" name="cooldownMinutes" type="text" inputmode="numeric" required value="${String(existing?.cooldownMinutes ?? 60)}" />
        </div>
      </div>

      <fieldset class="group-box">
        <legend>触发模式</legend>
        <div class="choice-row">
          <label class="choice-item">
            <input type="radio" name="triggerMode" value="cooldown" ${initialMode === "cooldown" ? "checked" : ""} />
            <span>冷却重复</span>
          </label>
          <label class="choice-item">
            <input type="radio" name="triggerMode" value="edge" ${initialMode === "edge" ? "checked" : ""} />
            <span>边缘穿越</span>
          </label>
        </div>
      </fieldset>

      <fieldset class="group-box">
        <legend>静默时段</legend>
        <div class="form-grid">
          <div class="field">
            <label for="rule-quiet-start">开始</label>
            <input id="rule-quiet-start" name="quietStart" type="time" value="${escapeHtml(existing?.quietStart ?? "")}" />
          </div>
          <div class="field">
            <label for="rule-quiet-end">结束</label>
            <input id="rule-quiet-end" name="quietEnd" type="time" value="${escapeHtml(existing?.quietEnd ?? "")}" />
          </div>
        </div>
      </fieldset>

      <fieldset class="group-box">
        <legend>推送通道</legend>
        ${
          state.channels.length
            ? `<div class="choice-row">
                ${state.channels
                  .map(
                    (ch) => `
                  <label class="choice-item">
                    <input type="checkbox" name="channelIds" value="${escapeHtml(ch.id)}" ${selectedChannelIds.has(ch.id) ? "checked" : ""} />
                    <span>${escapeHtml(ch.name)}</span>
                  </label>
                `,
                  )
                  .join("")}
              </div>`
            : `<p class="field-hint">请先添加推送通道</p>`
        }
      </fieldset>

      <div class="choice-row">
        <label class="choice-item">
          <input type="checkbox" name="dedupSamePrice" ${existing ? (existing.dedupSamePrice !== false ? "checked" : "") : "checked"} />
          <span>同价不重推</span>
        </label>
        <label class="choice-item">
          <input type="checkbox" name="enabled" ${existing ? (existing.enabled ? "checked" : "") : "checked"} />
          <span>启用</span>
        </label>
      </div>

      <div id="rule-form-error" class="field-error" role="alert"></div>

      <div class="dialog-actions">
        <button type="button" class="btn" id="rule-cancel">取消</button>
        <button type="submit" class="btn btn-primary" id="rule-save">保存</button>
      </div>
    </form>
  `;

  attachLightDismissFallback(dialog);
  dialog
    .querySelector("#rule-close-x")
    ?.addEventListener("click", () => dialog.close());
  dialog
    .querySelector("#rule-cancel")
    ?.addEventListener("click", () => dialog.close());

  const bankSelect = dialog.querySelector<HTMLSelectElement>("#rule-bank")!;
  const currencySelect =
    dialog.querySelector<HTMLSelectElement>("#rule-currency")!;
  const opSelect = dialog.querySelector<HTMLSelectElement>("#rule-operator")!;
  const thresholdLabel = dialog.querySelector("#rule-threshold-label")!;
  const thresholdHint = dialog.querySelector<HTMLElement>("#rule-threshold-hint")!;
  const thresholdInput =
    dialog.querySelector<HTMLInputElement>("#rule-threshold")!;
  const refEl = dialog.querySelector("#rule-live-ref")!;

  const updateOperatorHints = () => {
    const op = opSelect.value as RuleOperator;
    if (op === "low_30d") {
      thresholdLabel.innerHTML = '容差 % <span aria-hidden="true">*</span>';
      thresholdHint.hidden = true;
      thresholdInput.placeholder = "0 或 0.2";
      if (!thresholdInput.value) thresholdInput.value = "0.1";
    } else if (op === "pct_up" || op === "pct_down") {
      thresholdLabel.innerHTML = '24h 波动 % <span aria-hidden="true">*</span>';
      thresholdHint.hidden = true;
      thresholdInput.placeholder = "0.5";
    } else {
      thresholdLabel.innerHTML =
        '阈值 / 100 <span aria-hidden="true">*</span>';
      thresholdHint.hidden = true;
      thresholdInput.placeholder = "668.50";
    }
  };

  const updateRefHint = () => {
    const q = findQuote(bankSelect.value as BankCode, currencySelect.value);
    const s = findStats30d(bankSelect.value as BankCode, currencySelect.value);
    if (q) {
      const lowTxt = s?.minSpotSell ? ` · 30d最低 ${s.minSpotSell}` : "";
      refEl.textContent = `汇买 ${q.spotBuy ?? "—"} · 汇卖 ${q.spotSell ?? "—"}${lowTxt}`;
    } else {
      refEl.textContent = "";
    }
  };

  updateOperatorHints();
  updateRefHint();
  bankSelect.addEventListener("change", updateRefHint);
  currencySelect.addEventListener("change", updateRefHint);
  opSelect.addEventListener("change", updateOperatorHints);

  const form = dialog.querySelector<HTMLFormElement>("#rule-form")!;
  const errEl = dialog.querySelector("#rule-form-error")!;
  const saveBtn = dialog.querySelector<HTMLButtonElement>("#rule-save")!;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    errEl.textContent = "";
    const fd = new FormData(form);
    const channelIds = fd.getAll("channelIds").map(String);
    const payload = {
      name: String(fd.get("name") ?? "").trim(),
      bank: String(fd.get("bank")),
      currency: String(fd.get("currency")),
      rateField: String(fd.get("rateField")),
      operator: String(fd.get("operator")),
      threshold: Number(fd.get("threshold")),
      triggerMode: String(fd.get("triggerMode") ?? "cooldown"),
      cooldownMinutes: Number(fd.get("cooldownMinutes") ?? 60),
      quietStart: String(fd.get("quietStart") ?? "").trim() || null,
      quietEnd: String(fd.get("quietEnd") ?? "").trim() || null,
      timezone: "Asia/Shanghai",
      channelIds,
      enabled: fd.get("enabled") === "on",
      dedupSamePrice: fd.get("dedupSamePrice") === "on",
    };

    saveBtn.disabled = true;
    try {
      if (existing) {
        await api.updateRule(existing.id, payload);
        showToast("监控规则已更新", "ok");
      } else {
        await api.createRule(payload);
        showToast("监控规则已创建", "ok");
      }
      dialog.close();
      await loadAllData();
      renderApp();
    } catch (err) {
      errEl.textContent = err instanceof Error ? err.message : "保存失败";
    } finally {
      saveBtn.disabled = false;
    }
  });

  dialog.showModal();
}

function openChannelDialog(existing?: NotificationChannelView): void {
  const dialog = document.getElementById(
    "channel-dialog",
  ) as HTMLDialogElement | null;
  const body = document.getElementById("channel-dialog-body");
  if (!dialog || !body) return;

  type ChannelDrafts = {
    name: string;
    enabled: boolean;
    notify_hub: NotifyHubChannelConfig;
    bark: BarkChannelConfig;
    smtp: SmtpChannelConfig;
    smtpPortText: string;
    secrets: Record<ChannelType, string>;
  };

  let currentType: ChannelType = existing?.type ?? "notify_hub";
  const CHANNEL_TABS: Array<{ type: ChannelType; label: string }> = [
    { type: "notify_hub", label: "notify-hub" },
    { type: "bark", label: "Bark" },
    { type: "smtp", label: "SMTP" },
  ];

  const drafts: ChannelDrafts = {
    name: existing?.name ?? "",
    enabled: existing ? existing.enabled : true,
    notify_hub:
      existing?.type === "notify_hub"
        ? { ...(existing.config as NotifyHubChannelConfig) }
        : {
            mode: "service_binding",
            serverUrl: "",
            topic: "fx-monitor",
            topicName: "",
            level: "normal",
            waitForDispatch: true,
          },
    bark:
      existing?.type === "bark"
        ? { ...(existing.config as BarkChannelConfig) }
        : {
            serverUrl: "https://api.day.app",
            group: "FX-Monitor",
            level: "active",
            sound: "",
          },
    smtp:
      existing?.type === "smtp"
        ? {
            ...(existing.config as SmtpChannelConfig),
            to: [...(existing.config as SmtpChannelConfig).to],
          }
        : {
            host: "",
            port: 465,
            secureMode: "implicit_tls",
            username: "",
            from: "",
            to: [],
          },
    smtpPortText:
      existing?.type === "smtp"
        ? String((existing.config as SmtpChannelConfig).port)
        : "465",
    secrets: {
      notify_hub: "",
      bark: "",
      smtp: "",
    },
  };

  const captureCurrentDraft = () => {
    const form = dialog.querySelector<HTMLFormElement>("#channel-form");
    if (!form) return;
    const fd = new FormData(form);
    drafts.name = String(fd.get("name") ?? "");
    drafts.enabled = fd.get("enabled") === "on";
    if (currentType === "notify_hub") {
      drafts.notify_hub.mode =
        String(fd.get("nhMode") ?? drafts.notify_hub.mode) === "http"
          ? "http"
          : "service_binding";
      if (fd.has("nhServerUrl")) {
        drafts.notify_hub.serverUrl = String(fd.get("nhServerUrl") ?? "");
      }
      drafts.notify_hub.topic = String(fd.get("nhTopic") ?? "");
      drafts.notify_hub.topicName = String(fd.get("nhTopicName") ?? "");
      drafts.notify_hub.level = String(
        fd.get("nhLevel") ?? "normal",
      ) as NotifyHubChannelConfig["level"];
      drafts.notify_hub.waitForDispatch = fd.get("nhWaitForDispatch") === "on";
      drafts.secrets.notify_hub = String(fd.get("nhSecret") ?? "");
    } else if (currentType === "bark") {
      drafts.bark.serverUrl = String(fd.get("barkServerUrl") ?? "");
      drafts.bark.group = String(fd.get("barkGroup") ?? "");
      drafts.bark.level = String(
        fd.get("barkLevel") ?? "active",
      ) as BarkChannelConfig["level"];
      drafts.bark.sound = String(fd.get("barkSound") ?? "");
      drafts.secrets.bark = String(fd.get("barkSecret") ?? "");
    } else {
      drafts.smtp.host = String(fd.get("smtpHost") ?? "");
      drafts.smtpPortText = String(fd.get("smtpPort") ?? "");
      drafts.smtp.secureMode =
        String(fd.get("smtpSecureMode") ?? "implicit_tls") === "starttls"
          ? "starttls"
          : "implicit_tls";
      drafts.smtp.username = String(fd.get("smtpUsername") ?? "");
      drafts.smtp.from = String(fd.get("smtpFrom") ?? "");
      drafts.smtp.to = String(fd.get("smtpTo") ?? "")
        .split(/[,;\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      drafts.secrets.smtp = String(fd.get("smtpSecret") ?? "");
    }
  };

  const renderChannelFields = (type: ChannelType): string => {
    const reqMark = existing ? "" : ' <span aria-hidden="true">*</span>';
    const secretPlaceholder = existing ? "已加密，留空不修改" : "";
    if (type === "notify_hub") {
      const cfg = drafts.notify_hub;
      return `
        <div class="form-grid">
          <div class="field">
            <label for="ch-name">名称 <span aria-hidden="true">*</span></label>
            <input id="ch-name" name="name" type="text" required maxlength="60" value="${escapeHtml(drafts.name)}" placeholder="notify-hub" />
          </div>
          <div class="field">
            <label for="nh-mode">连接方式</label>
            <select id="nh-mode" name="nhMode">
              <option value="service_binding" ${cfg.mode !== "http" ? "selected" : ""}>Service Binding</option>
              <option value="http" ${cfg.mode === "http" ? "selected" : ""}>HTTPS URL</option>
            </select>
          </div>
        </div>
        ${
          cfg.mode === "http"
            ? `<div class="field">
                <label for="nh-url">HTTPS URL <span aria-hidden="true">*</span></label>
                <input id="nh-url" name="nhServerUrl" type="url" autocorrect="off" autocapitalize="none" spellcheck="false" value="${escapeHtml(cfg.serverUrl ?? "")}" placeholder="https://notify.example.com" />
              </div>`
            : ""
        }
        <div class="form-grid">
          <div class="field">
            <label for="nh-topic">Topic <span aria-hidden="true">*</span></label>
            <input id="nh-topic" name="nhTopic" type="text" autocorrect="off" autocapitalize="none" spellcheck="false" value="${escapeHtml(cfg.topic)}" placeholder="fx-monitor" />
          </div>
          <div class="field">
            <label for="nh-topic-name">显示名</label>
            <input id="nh-topic-name" name="nhTopicName" type="text" value="${escapeHtml(cfg.topicName ?? "")}" placeholder="银行结售汇监控" />
          </div>
        </div>
        <div class="field">
          <label for="nh-token">Push Token${reqMark}</label>
          <div class="password-wrap">
            <input id="nh-token" name="nhSecret" type="password" autocomplete="new-password" autocorrect="off" autocapitalize="none" spellcheck="false" value="${escapeHtml(drafts.secrets.notify_hub)}" placeholder="${secretPlaceholder}" />
            <button type="button" class="btn" data-toggle-pwd="nh-token" aria-pressed="false">显示</button>
          </div>
        </div>
        <div class="form-grid">
          <div class="field">
            <label for="nh-level">提醒级别</label>
            <select id="nh-level" name="nhLevel">
              <option value="normal" ${(cfg.level ?? "normal") === "normal" ? "selected" : ""}>normal</option>
              <option value="time_sensitive" ${cfg.level === "time_sensitive" ? "selected" : ""}>time_sensitive</option>
              <option value="silent" ${cfg.level === "silent" ? "selected" : ""}>silent</option>
              <option value="sync_only" ${cfg.level === "sync_only" ? "selected" : ""}>sync_only</option>
            </select>
          </div>
          <div class="field">
            <label class="choice-item">
              <input type="checkbox" name="nhWaitForDispatch" ${cfg.waitForDispatch !== false ? "checked" : ""} />
              <span>等待回执</span>
            </label>
          </div>
        </div>
      `;
    }

    if (type === "bark") {
      const cfg = drafts.bark;
      return `
        <div class="field">
          <label for="ch-name">名称 <span aria-hidden="true">*</span></label>
          <input id="ch-name" name="name" type="text" required maxlength="60" value="${escapeHtml(drafts.name)}" placeholder="iPhone Bark" />
        </div>
        <div class="field">
          <label for="bark-url">Server URL <span aria-hidden="true">*</span></label>
          <input id="bark-url" name="barkServerUrl" type="url" autocorrect="off" autocapitalize="none" spellcheck="false" value="${escapeHtml(cfg.serverUrl)}" placeholder="https://api.day.app" />
        </div>
        <div class="field">
          <label for="bark-key">Device Key${reqMark}</label>
          <div class="password-wrap">
            <input id="bark-key" name="barkSecret" type="password" autocomplete="new-password" autocorrect="off" autocapitalize="none" spellcheck="false" value="${escapeHtml(drafts.secrets.bark)}" placeholder="${secretPlaceholder}" />
            <button type="button" class="btn" data-toggle-pwd="bark-key" aria-pressed="false">显示</button>
          </div>
        </div>
        <div class="form-grid">
          <div class="field">
            <label for="bark-group">分组</label>
            <input id="bark-group" name="barkGroup" type="text" value="${escapeHtml(cfg.group ?? "FX-Monitor")}" />
          </div>
          <div class="field">
            <label for="bark-level">提醒级别</label>
            <select id="bark-level" name="barkLevel">
              <option value="active" ${cfg.level === "active" ? "selected" : ""}>active</option>
              <option value="timeSensitive" ${cfg.level === "timeSensitive" ? "selected" : ""}>timeSensitive</option>
              <option value="passive" ${cfg.level === "passive" ? "selected" : ""}>passive</option>
            </select>
          </div>
        </div>
        <div class="field">
          <label for="bark-sound">提示音</label>
          <input id="bark-sound" name="barkSound" type="text" value="${escapeHtml(cfg.sound ?? "")}" placeholder="minuet" />
        </div>
      `;
    }

    const cfg = drafts.smtp;
    return `
      <div class="field">
        <label for="ch-name">名称 <span aria-hidden="true">*</span></label>
        <input id="ch-name" name="name" type="text" required maxlength="60" value="${escapeHtml(drafts.name)}" placeholder="QQ 邮箱" />
      </div>
      <div class="preset-row" role="group" aria-label="邮箱预设">
        <button type="button" class="btn btn-sm" data-smtp-preset="qq">QQ</button>
        <button type="button" class="btn btn-sm" data-smtp-preset="163">163</button>
        <button type="button" class="btn btn-sm" data-smtp-preset="gmail">Gmail</button>
        <button type="button" class="btn btn-sm" data-smtp-preset="outlook">Outlook</button>
      </div>
      <div class="form-grid">
        <div class="field">
          <label for="smtp-host">服务器 <span aria-hidden="true">*</span></label>
          <input id="smtp-host" name="smtpHost" type="text" autocorrect="off" autocapitalize="none" spellcheck="false" value="${escapeHtml(cfg.host)}" placeholder="smtp.qq.com" />
        </div>
        <div class="field">
          <label for="smtp-port">端口 <span aria-hidden="true">*</span></label>
          <input id="smtp-port" name="smtpPort" type="text" inputmode="numeric" value="${escapeHtml(drafts.smtpPortText)}" />
        </div>
      </div>
      <div class="field">
        <label for="smtp-mode">加密</label>
        <select id="smtp-mode" name="smtpSecureMode">
          <option value="implicit_tls" ${cfg.secureMode === "implicit_tls" ? "selected" : ""}>TLS (465)</option>
          <option value="starttls" ${cfg.secureMode === "starttls" ? "selected" : ""}>STARTTLS (587)</option>
        </select>
      </div>
      <div class="form-grid">
        <div class="field">
          <label for="smtp-user">用户名 <span aria-hidden="true">*</span></label>
          <input id="smtp-user" name="smtpUsername" type="text" autocomplete="username" autocorrect="off" autocapitalize="none" spellcheck="false" value="${escapeHtml(cfg.username)}" placeholder="your@qq.com" />
        </div>
        <div class="field">
          <label for="smtp-pass">密码 / 授权码${reqMark}</label>
          <div class="password-wrap">
            <input id="smtp-pass" name="smtpSecret" type="password" autocomplete="new-password" value="${escapeHtml(drafts.secrets.smtp)}" placeholder="${secretPlaceholder}" />
            <button type="button" class="btn" data-toggle-pwd="smtp-pass" aria-pressed="false">显示</button>
          </div>
        </div>
      </div>
      <div class="form-grid">
        <div class="field">
          <label for="smtp-from">发件人 <span aria-hidden="true">*</span></label>
          <input id="smtp-from" name="smtpFrom" type="email" autocorrect="off" autocapitalize="none" spellcheck="false" value="${escapeHtml(cfg.from)}" placeholder="your@qq.com" />
        </div>
        <div class="field">
          <label for="smtp-to">收件人 <span aria-hidden="true">*</span></label>
          <input id="smtp-to" name="smtpTo" type="text" autocorrect="off" autocapitalize="none" spellcheck="false" value="${escapeHtml(cfg.to.join(", "))}" placeholder="a@example.com, b@example.com" />
        </div>
      </div>
    `;
  };

  const activeLabel =
    CHANNEL_TABS.find((t) => t.type === currentType)?.label ?? currentType;

  const renderDialogContent = (focusTab?: boolean) => {
    const tablistHtml = existing
      ? ""
      : `
        <div class="channel-tablist" role="tablist" aria-label="通道类型">
          ${CHANNEL_TABS.map(
            (tab) => `
              <button
                type="button"
                role="tab"
                class="channel-tab"
                id="ch-tab-${tab.type}"
                data-channel-tab="${tab.type}"
                aria-selected="${tab.type === currentType}"
                tabindex="${tab.type === currentType ? "0" : "-1"}"
              >${tab.label}</button>
            `,
          ).join("")}
        </div>
      `;

    body.innerHTML = `
      <div class="dialog-header">
        <h1 id="channel-dialog-title">${existing ? `编辑 ${escapeHtml(activeLabel)}` : "新增推送通道"}</h1>
        <button type="button" class="btn btn-ghost btn-sm" id="ch-close-x" aria-label="关闭弹窗">关闭</button>
      </div>
      ${tablistHtml}
      <div
        class="channel-tabpanel"
        ${existing ? "" : `role="tabpanel" aria-labelledby="ch-tab-${currentType}"`}
      >
        <form id="channel-form" class="form-stack" method="post" novalidate>
          ${renderChannelFields(currentType)}
          <label class="choice-item">
            <input type="checkbox" name="enabled" ${drafts.enabled ? "checked" : ""} />
            <span>启用</span>
          </label>
          <div id="channel-form-error" class="field-error" role="alert"></div>
          <div class="dialog-actions">
            <button type="button" class="btn" id="ch-cancel">取消</button>
            <button type="submit" class="btn btn-primary" id="ch-save">保存</button>
          </div>
        </form>
      </div>
    `;

    dialog
      .querySelector("#ch-close-x")
      ?.addEventListener("click", () => dialog.close());
    dialog
      .querySelector("#ch-cancel")
      ?.addEventListener("click", () => dialog.close());

    const tabButtons = Array.from(
      dialog.querySelectorAll<HTMLButtonElement>("[data-channel-tab]"),
    );
    tabButtons.forEach((btn, idx) => {
      btn.addEventListener("click", () => {
        const next = btn.dataset.channelTab as ChannelType;
        if (next === currentType) return;
        captureCurrentDraft();
        currentType = next;
        renderDialogContent(true);
      });
      btn.addEventListener("keydown", (ev) => {
        let targetIdx = -1;
        if (ev.key === "ArrowRight") targetIdx = (idx + 1) % tabButtons.length;
        else if (ev.key === "ArrowLeft")
          targetIdx = (idx - 1 + tabButtons.length) % tabButtons.length;
        else if (ev.key === "Home") targetIdx = 0;
        else if (ev.key === "End") targetIdx = tabButtons.length - 1;
        if (targetIdx >= 0) {
          ev.preventDefault();
          const next = tabButtons[targetIdx].dataset.channelTab as ChannelType;
          captureCurrentDraft();
          currentType = next;
          renderDialogContent(true);
        }
      });
    });

    if (focusTab) {
      dialog
        .querySelector<HTMLButtonElement>(`#ch-tab-${currentType}`)
        ?.focus();
    }

    const nhModeSelect = dialog.querySelector<HTMLSelectElement>("#nh-mode");
    nhModeSelect?.addEventListener("change", () => {
      captureCurrentDraft();
      renderDialogContent(false);
      dialog.querySelector<HTMLSelectElement>("#nh-mode")?.focus();
    });

    dialog
      .querySelectorAll<HTMLButtonElement>("[data-toggle-pwd]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const inp = dialog.querySelector<HTMLInputElement>(
            `#${btn.dataset.togglePwd!}`,
          );
          if (!inp) return;
          const showing = inp.type === "text";
          inp.type = showing ? "password" : "text";
          btn.setAttribute("aria-pressed", String(!showing));
          btn.textContent = showing ? "显示" : "隐藏";
        });
      });

    const presets: Record<
      string,
      { host: string; port: string; mode: "implicit_tls" | "starttls" }
    > = {
      qq: { host: "smtp.qq.com", port: "465", mode: "implicit_tls" },
      "163": { host: "smtp.163.com", port: "465", mode: "implicit_tls" },
      gmail: { host: "smtp.gmail.com", port: "587", mode: "starttls" },
      outlook: { host: "smtp-mail.outlook.com", port: "587", mode: "starttls" },
    };
    dialog
      .querySelectorAll<HTMLButtonElement>("[data-smtp-preset]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const p = presets[btn.dataset.smtpPreset!];
          if (!p) return;
          dialog.querySelector<HTMLInputElement>("#smtp-host")!.value = p.host;
          dialog.querySelector<HTMLInputElement>("#smtp-port")!.value = p.port;
          dialog.querySelector<HTMLSelectElement>("#smtp-mode")!.value = p.mode;
        });
      });

    const errEl = dialog.querySelector("#channel-form-error")!;
    const portInput = dialog.querySelector<HTMLInputElement>("#smtp-port");
    portInput?.addEventListener("blur", () => {
      if (Number(portInput.value) === 25) {
        portInput.setCustomValidity("禁用 25 端口");
        errEl.textContent = "禁用 25 端口，请使用 465 或 587";
      } else {
        portInput.setCustomValidity("");
      }
    });
    portInput?.addEventListener("input", () => {
      portInput.setCustomValidity("");
      errEl.textContent = "";
    });

    const form = dialog.querySelector<HTMLFormElement>("#channel-form")!;
    const saveBtn = dialog.querySelector<HTMLButtonElement>("#ch-save")!;

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      errEl.textContent = "";
      captureCurrentDraft();
      const name = drafts.name.trim();
      const enabled = drafts.enabled;

      let config: Record<string, unknown>;
      let secret: string;

      if (currentType === "notify_hub") {
        const cfg = drafts.notify_hub;
        config = {
          mode: cfg.mode,
          serverUrl:
            cfg.mode === "http" ? (cfg.serverUrl ?? "").trim() : undefined,
          topic: cfg.topic.trim(),
          topicName: cfg.topicName?.trim() || undefined,
          level: cfg.level || "normal",
          waitForDispatch: cfg.waitForDispatch !== false,
        };
        secret = drafts.secrets.notify_hub.trim();
      } else if (currentType === "bark") {
        const cfg = drafts.bark;
        config = {
          serverUrl: cfg.serverUrl.trim(),
          group: (cfg.group ?? "FX-Monitor").trim(),
          level: cfg.level || "active",
          sound: cfg.sound?.trim() || undefined,
        };
        secret = drafts.secrets.bark.trim();
      } else {
        const cfg = drafts.smtp;
        const rawPort = drafts.smtpPortText.trim();
        const port = Number(rawPort);
        if (
          !rawPort ||
          !/^\d+$/.test(rawPort) ||
          !Number.isInteger(port) ||
          port < 1 ||
          port > 65535
        ) {
          errEl.textContent = "端口需为 1–65535 的整数";
          portInput?.focus();
          return;
        }
        if (port === 25) {
          errEl.textContent = "禁用 25 端口，请使用 465 或 587";
          portInput?.focus();
          return;
        }
        config = {
          host: cfg.host.trim(),
          port,
          secureMode: cfg.secureMode,
          username: cfg.username.trim(),
          from: cfg.from.trim(),
          to: cfg.to,
        };
        secret = drafts.secrets.smtp.trim();
      }

      saveBtn.disabled = true;
      try {
        if (existing) {
          await api.updateChannel(existing.id, {
            name,
            config,
            secret: secret || undefined,
            enabled,
          });
          showToast("通道已更新", "ok");
        } else {
          await api.createChannel({
            name,
            type: currentType,
            config,
            secret,
            enabled,
          });
          showToast("通道已创建", "ok");
        }
        dialog.close();
        await loadAllData();
        renderApp();
      } catch (err) {
        errEl.textContent = err instanceof Error ? err.message : "保存失败";
      } finally {
        saveBtn.disabled = false;
      }
    });
  };

  attachLightDismissFallback(dialog);
  renderDialogContent(false);
  dialog.showModal();
  dialog.querySelector<HTMLInputElement>("#ch-name")?.focus();
}

function bindToolbarKeyboardFallback(): void {
  if ("focusGroup" in HTMLElement.prototype) return;
  document
    .querySelectorAll<HTMLElement>('[role="toolbar"][focusgroup]')
    .forEach((bar) => {
      const items = Array.from(
        bar.querySelectorAll<HTMLElement>("button, input"),
      );
      if (items.length === 0) return;
      items.forEach((el, idx) => {
        el.tabIndex = idx === 0 ? 0 : -1;
      });
      bar.addEventListener("focusin", ({ target }) => {
        if (target instanceof HTMLElement && items.includes(target)) {
          items.forEach((el) => {
            el.tabIndex = el === target ? 0 : -1;
          });
        }
      });
      bar.addEventListener("keydown", (ev) => {
        const active = document.activeElement;
        if (!(active instanceof HTMLElement)) return;
        // Let cursor navigation work naturally inside text inputs
        if (active.tagName === "INPUT") return;
        const idx = items.indexOf(active);
        if (idx < 0) return;
        let nextIdx = -1;
        if (ev.key === "ArrowRight") nextIdx = (idx + 1) % items.length;
        else if (ev.key === "ArrowLeft")
          nextIdx = (idx - 1 + items.length) % items.length;
        else if (ev.key === "Home") nextIdx = 0;
        else if (ev.key === "End") nextIdx = items.length - 1;
        if (nextIdx >= 0) {
          ev.preventDefault();
          items[nextIdx].focus();
        }
      });
    });
}

function bindCurrencySelectButtons(scope: ParentNode): void {
  scope
    .querySelectorAll<HTMLButtonElement>("[data-select-currency]")
    .forEach((btn) => {
      btn.addEventListener("click", async () => {
        state.selectedCurrency = btn.dataset.selectCurrency!;
        await loadHistory();
        renderApp();
      });
    });
}

function bindAppEvents(): void {
  const chartContainer = document.getElementById("chart-container");
  if (chartContainer && activeChartBinder) {
    activeChartBinder(chartContainer);
  }
  bindToolbarKeyboardFallback();

  document.querySelectorAll<HTMLButtonElement>("[data-nav]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.page = btn.dataset.nav as PageKey;
      renderApp();
    });
  });

  document.getElementById("btn-refresh")?.addEventListener("click", async () => {
    state.refreshing = true;
    renderApp();
    try {
      const res = await api.refreshRates();
      await loadAllData();
      const failed = res.sources.filter((s) => !s.ok);
      if (failed.length > 0) {
        showToast(
          `刷新完成（新增 ${res.insertedRates} 条，异常源：${failed.map((f) => f.bank).join(", ")}）`,
          "error",
        );
      } else {
        showToast(
          `已刷新：新增 ${res.insertedRates} 条变动，发送 ${res.alertsSent} 条提醒`,
          "ok",
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "刷新失败", "error");
    } finally {
      state.refreshing = false;
      renderApp();
    }
  });

  document.getElementById("btn-logout")?.addEventListener("click", async () => {
    await api.logout();
    state.auth = await api.getAuthMe();
    renderApp();
    showToast("已退出登录");
  });

  document
    .getElementById("btn-quick-low30-rule")
    ?.addEventListener("click", () => {
      openRuleDialog(undefined, {
        operator: "low_30d",
        name: `${BANKS[state.chartBank].shortName} ${state.selectedCurrency} 30天购汇低点`,
        threshold: 0.1,
      });
    });

  document.querySelectorAll<HTMLButtonElement>("[data-unit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.unitDivisor = btn.dataset.unit === "100" ? 100 : 1;
      renderApp();
    });
  });

  document
    .querySelectorAll<HTMLButtonElement>("[data-exec-dir]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        state.execDirection = btn.dataset.execDir as ExecutionDirection;
        renderApp();
      });
    });

  document
    .querySelectorAll<HTMLButtonElement>("[data-exec-inst]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        state.execInstrument = btn.dataset.execInst as ExecutionInstrument;
        renderApp();
      });
    });

  document
    .querySelectorAll<HTMLButtonElement>("[data-exec-bench]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        state.execBenchmark = btn.dataset.execBench as BenchmarkMode;
        renderApp();
      });
    });

  const amountInput = document.getElementById(
    "exec-amount",
  ) as HTMLInputElement | null;
  amountInput?.addEventListener("input", () => {
    state.execAmountText = amountInput.value;
    const parsed = Number(amountInput.value.replace(/,/g, "").trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      state.execAmount = Math.min(parsed, 100_000_000);
      const container = document.getElementById("spread-workbench-body");
      if (container) {
        const dec = getDecimalsForCurrency(
          state.selectedCurrency,
          state.unitDivisor,
        );
        container.innerHTML = renderSpreadWorkbenchBody(
          state.selectedCurrency,
          dec,
        );
      }
    }
  });

  document
    .querySelectorAll<HTMLButtonElement>("[data-compare-mode]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        state.compareMode = btn.dataset.compareMode as CompareMode;
        renderApp();
      });
    });

  bindCurrencySelectButtons(document);

  document
    .querySelectorAll<HTMLButtonElement>("[data-chart-mode]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        state.chartMode = btn.dataset.chartMode as ChartMode;
        renderApp();
      });
    });

  document
    .querySelectorAll<HTMLButtonElement>("[data-chart-bank]")
    .forEach((btn) => {
      btn.addEventListener("click", async () => {
        state.chartBank = btn.dataset.chartBank as BankCode;
        await loadHistory();
        renderApp();
      });
    });

  document
    .querySelectorAll<HTMLButtonElement>("[data-chart-range]")
    .forEach((btn) => {
      btn.addEventListener("click", async () => {
        state.chartRange = btn.dataset.chartRange as AppState["chartRange"];
        await loadHistory();
        renderApp();
      });
    });

  // Incremental tbody update on search input (avoids full-app re-render jitter)
  const searchInput = document.getElementById(
    "currency-filter",
  ) as HTMLInputElement | null;
  searchInput?.addEventListener("input", () => {
    state.searchQuery = searchInput.value;
    const tbody = document.getElementById("compare-tbody");
    if (tbody) {
      tbody.innerHTML =
        renderCompareTableRows() ||
        `<tr><td colspan="7" class="empty-state">未找到匹配币种</td></tr>`;
      bindCurrencySelectButtons(tbody);
    }
  });

  document
    .getElementById("btn-new-rule")
    ?.addEventListener("click", () => openRuleDialog());
  document
    .querySelectorAll<HTMLButtonElement>("[data-edit-rule]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const rule = state.rules.find((r) => r.id === btn.dataset.editRule);
        if (rule) openRuleDialog(rule);
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-toggle-rule]")
    .forEach((btn) => {
      btn.addEventListener("click", async () => {
        const rule = state.rules.find((r) => r.id === btn.dataset.toggleRule);
        if (!rule) return;
        try {
          await api.updateRule(rule.id, { ...rule, enabled: !rule.enabled });
          await loadAllData();
          renderApp();
          showToast(rule.enabled ? "规则已暂停" : "规则已启用", "ok");
        } catch (err) {
          showToast(err instanceof Error ? err.message : "更新失败", "error");
        }
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-delete-rule]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const rule = state.rules.find((r) => r.id === btn.dataset.deleteRule);
        if (!rule) return;
        openConfirmDialog(
          "删除监控规则",
          `确定要删除规则「${rule.name}」吗？`,
          async () => {
            try {
              await api.deleteRule(rule.id);
              await loadAllData();
              renderApp();
              showToast("规则已删除", "ok");
            } catch (err) {
              showToast(
                err instanceof Error ? err.message : "删除失败",
                "error",
              );
            }
          },
        );
      });
    });

  document
    .getElementById("btn-new-channel")
    ?.addEventListener("click", () => openChannelDialog());
  document
    .querySelectorAll<HTMLButtonElement>("[data-edit-channel]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const ch = state.channels.find((c) => c.id === btn.dataset.editChannel);
        if (ch) openChannelDialog(ch);
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-delete-channel]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const ch = state.channels.find(
          (c) => c.id === btn.dataset.deleteChannel,
        );
        if (!ch) return;
        openConfirmDialog(
          "删除推送通道",
          `确定要删除推送通道「${ch.name}」吗？`,
          async () => {
            try {
              await api.deleteChannel(ch.id);
              await loadAllData();
              renderApp();
              showToast("推送通道已删除", "ok");
            } catch (err) {
              showToast(
                err instanceof Error ? err.message : "删除失败",
                "error",
              );
            }
          },
        );
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-test-channel]")
    .forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.testChannel!;
        state.testingChannelId = id;
        renderApp();
        try {
          await api.testChannel(id);
          showToast("测试推送已发送", "ok");
        } catch (err) {
          showToast(
            `测试推送失败：${err instanceof Error ? err.message : String(err)}`,
            "error",
          );
        } finally {
          state.testingChannelId = null;
          await loadAllData();
          renderApp();
        }
      });
    });
}

async function bootstrap(): Promise<void> {
  renderApp();
  try {
    state.auth = await api.getAuthMe();
    if (state.auth.authenticated) {
      await loadAllData();
    }
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      state.auth = {
        authenticated: false,
        method: "none",
        email: null,
        accessEnabled: false,
        passwordEnabled: true,
        authConfigured: true,
      };
    } else {
      showToast(err instanceof Error ? err.message : "初始化失败", "error");
    }
  } finally {
    state.loading = false;
    renderApp();
  }
}

void bootstrap();
