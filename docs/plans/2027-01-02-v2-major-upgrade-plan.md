# Bank FX Monitor v2.0 Major Upgrade Plan

- **Status:** Phase 1 Merged (PR #7) · Phase 2 Implemented (PR #8)
- **Date:** 2027-01-02
- **Scope:** FX spread analysis methodology upgrade, official & composite middle-rate benchmarking, decision-grade dashboard/charts, rule engine v2, and phased roadmap.

## 1. Current Baseline & Gaps

Based on the live deployment (`main` @ `12af8b5`, D1 `bank-fx-monitor-db`) and code audit:

1. **Conflated `middle_rate` semantics across sources**:
   - `boc.middleRate` is **中行折算价** (anchored daily near the PBOC/CFETS central parity; e.g. live USD `669.88` sits *above* BOC's real-time `[665.43, 668.23]` quote range).
   - `cib.middleRate` / `cib_global.middleRate` is computed as `(spotBuy + spotSell) / 2` (the bank's own quote mid-price, e.g. `667.01`).
   - Mixing these under one `middle_rate` column prevents accurate cross-bank comparison against a unified benchmark.
2. **Single-dimension spread comparison**:
   - `src/shared/analytics.ts` currently computes only symmetric bank-local `bidAskSpread`, `spreadPct`, `spreadBps`, and `oneWayCostPer10k = bidAskSpread / 2`.
   - It does not measure **directional effective markup** against a common mid-market rate, **quote skew** (a bank quoting lower overall can offer cheaper FX purchase even with a slightly wider spread), **spot vs cash spread** (e.g. CIB EUR cash buy carries ~3.16% loss vs BOC 0%), or **historical spread regime** (percentile / Z-score / weekend widening).
3. **Rule engine & chart gaps**:
   - Only 30-day *sell low* (`low_30d`) is supported; no 30-day *buy high* (`high_30d`) for 结汇, no parity-deviation or spread-narrowing triggers.
   - `runSyncAndEvaluate` reads `get30DayStats` *after* inserting new quotes, making `pctChange` `0%` on a fresh low breakout.
   - Charts show only `spotBuy` / `spotSell` without central parity overlay, spread bps trend, or interactive hover inspection.
4. **Deferred items from PR #4 / PR #6**:
   - Normalize `compareBankSpreads` sorting by unit-normalized spread (`spreadPct` / `spreadBps`) rather than raw `bidAskSpread`.
   - Unify the 30-day low baseline bank between top strip and spread table.
   - Restore `#ch-name` autofocus in channel dialog and remove unused legacy CSS rules (`.brand-sub`, `.section-subtitle`, `.spread-note`).

---

## 2. Core Upgrade: Middle-Rate Benchmarking & Professional Spread Analytics

### 2.1 Separating Three Distinct Middle-Rate Benchmarks

| Benchmark | Identifier | Definition & Source | Financial Meaning |
| --- | --- | --- | --- |
| **央行/CFETS 中间价** | `cfets_parity` | Official daily CNY Central Parity published at 09:15 CST by CFETS (`chinamoney.com.cn` CCPR JSON), with `boc.middleRate` as fallback when CFETS is unavailable or currency is unlisted. | Policy anchor & daily fixing benchmark. Identifies when live bank sell rates trade at a **discount below official parity** (negative deviation). Fixed intraday, so not a live fair-value mid. |
| **跨行实时市场中值** | `market_mid` | Composite real-time mid computed across active banks: median of `bank_mid_i` (or best-bid/best-ask midpoint `(max(spotBuy) + min(spotSell)) / 2`). | Neutral real-time yardstick for measuring **true directional execution markup** and **bank quote skew** without stale-fixing distortion. |
| **本行买卖中值** | `bank_mid` | `(spotBuy + spotSell) / 2` per bank. | Measures a bank's own symmetric bid-ask width (also the base for CIB Global Life's 50% spread discount). |

### 2.2 Spread Analysis Methods to Incorporate (`src/shared/analytics.ts`)

All formulas remain pure, unit-normalized, and shared between Worker and Client:

1. **Quoted Bid-Ask Spread (Normalized)**
   - `bidAskSpread = spotSell - spotBuy`
   - `spreadPct = (bidAskSpread / bankMid) * 100`, `spreadBps = spreadPct * 100`
   - Ranking uses `spreadPct` (safe across differing `unit` values).
2. **Directional Effective Markup vs `market_mid` (Execution Cost)**
   - **购汇加点 (Buy FX / `spotSell`)**: `sellMarkupPct = ((spotSell - marketMid) / marketMid) * 100` (`sellMarkupBps`)
   - **结汇加点 (Sell FX / `spotBuy`)**: `buyMarkupPct = ((marketMid - spotBuy) / marketMid) * 100` (`buyMarkupBps`)
   - **报价偏斜度 (Quote Skew)**: `skewBps = ((bankMid - marketMid) / marketMid) * 10_000`
     - Negative skew favors 购汇 (bank shades quotes downward); positive skew favors 结汇.
3. **Central Parity Deviation vs `cfets_parity`**
   - **购汇相对中间价偏离**: `sellVsParityPct = ((spotSell - parity) / parity) * 100` (`sellVsParityBps`, `sellVsParityDiff`)
   - **结汇相对中间价偏离**: `buyVsParityPct = ((spotBuy - parity) / parity) * 100` (`buyVsParityBps`)
   - **本行中值相对中间价偏离**: `midVsParityPct = ((bankMid - parity) / parity) * 100` (reflects intraday market drift from the 09:15 fixing).
4. **Amount & Direction Execution Calculator**
   - Supports **购汇 / 结汇 / 往返**, **现汇 / 现钞**, and custom amount (default `10,000` FX units or CNY budget).
   - Computes exact RMB paid/received, implicit cost vs `market_mid`, implicit diff vs `cfets_parity`, and savings vs worst/best channel.
5. **Spot vs Cash Spread Breakdown**
   - `cashBuyPenaltyPct = ((spotBuy - cashBuy) / spotBuy) * 100` (quantifies cash-to-spot conversion loss; e.g. BOC 0% vs CIB ~0.8–3.2%).
   - `cashBidAskSpreadPct = ((cashSell - cashBuy) / cashMid) * 100`.
6. **Historical Spread Regime (30d / 90d)**
   - **Spread Percentile Rank (`P0–P100`)**: where current `spreadBps` sits within its 30d/90d distribution.
   - **Spread Z-Score**: `z = (currentSpreadBps - meanSpreadBps) / stdSpreadBps`; flags **点差走阔** (`z >= 2.0` or `>= P85`) and **点差收窄** (`<= P15`).
   - **Session Split (工作日盘中 vs 周末/非交易时段)**: aggregates average spread during Beijing weekday trading hours vs off-hours/weekends so users see the concrete cost of weekend FX conversion.
7. **Cross-Bank Synthetic Spread (Best-of-Breed)**
   - `syntheticSpread = min(spotSell) - max(spotBuy)` across channels, showing the gap between single-bank round-trip cost and optimal multi-bank execution.

---

## 3. Architecture & Data Model Changes

### 3.1 New D1 Table: `fx_reference_rates` (Migration `0004`)

Keep official benchmarks separate from retail bank quotes in `fx_rates`:

```sql
CREATE TABLE IF NOT EXISTS fx_reference_rates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL CHECK (source IN ('cfets_parity', 'boc_conversion')),
  currency TEXT NOT NULL,
  unit REAL NOT NULL DEFAULT 100,
  rate REAL NOT NULL,
  rate_date TEXT NOT NULL,      -- YYYY-MM-DD (Beijing trading day)
  published_at TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  UNIQUE (source, currency, rate_date)
);
CREATE INDEX IF NOT EXISTS idx_fx_ref_source_curr_date
  ON fx_reference_rates (source, currency, rate_date DESC);
```

- **Same-price alert deduplication (Migration `0004`)**:
  - Adds `dedup_same_price INTEGER NOT NULL DEFAULT 1` and `last_triggered_value REAL` to `monitor_rules`, backfilling `last_triggered_value` from each rule's latest `status = 'sent'` entry in `alert_logs`.
  - When enabled (`同价不重推`, default on and configurable per rule), identical rate values (`|actualValue - lastTriggeredValue| < 1e-6`) are skipped (`skipReason: "same_price"`) even after cooldown expires, eliminating weekend/stale-quote repeat spam while immediately notifying when the price changes.
  - Editing a rule's target bank, currency, rate field, operator, or threshold automatically clears `last_triggered_value`.
- **Precomputed 30d spread stats**: Extend `/api/rates/latest` to return `referenceRates` and `spreadStats30d` (min/avg/max/p15/p85/std/weekdayAvg/weekendAvg), and `/api/rates/history` to return `referenceHistory` (including the latest pre-window parity per source for weekend/holiday continuity).

### 3.2 UI Design Alignment (`AGENTS.md` Minimalist Rule)

> Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.

- **No explanatory prose blocks or formula tooltips by default**; let aligned columns, segmented controls, and compact numeric deltas communicate directly.
- **Spread Comparison Section upgrades**:
  - Compact toolbar in section header: segmented toggles `[购汇 | 结汇]` · `[现汇 | 现钞]` · `[相对市场中值 | 相对央行中间价]` + compact amount input (`10,000`).
  - Columns adapt cleanly to direction: `渠道 | 牌价 | 点差 | 相对基准 | 实付/实得 | 较最差省 | 30日点差分位`.
  - Weekend / wide-spread indicator uses a single restrained `tag-warning` (`点差走阔`) next to the percentile when `z >= 1.5` or `> P85`.
- **Chart Section upgrades (`src/client/chart.ts`)**:
  - View mode switcher: `[牌价 | 点差 bps | 中间价偏离]`.
  - Overlay CFETS central parity as a subtle dashed step line in 牌价 mode.
  - Lightweight pointer/touch crosshair tooltip showing exact timestamp, buy/sell, parity, spread bps, and parity delta.

### 3.3 Rule Engine v2 & `notify-hub` Synergy

- Fix 30d baseline ordering in `runSyncAndEvaluate`: read 30d stats *before* inserting newly fetched quotes so breakout alerts report exact breakthrough percentage, and track `dedup_same_price` / `last_triggered_value` so identical prices do not repeatedly fire alerts.
- New rule operators (Migration `0005`):
  - `high_30d`: 30-day high alert for **结汇** (`spot_buy` / `cash_buy`), symmetric with `low_30d`.
  - `parity_dev_lte` / `parity_dev_gte`: rate deviation vs `cfets_parity` (e.g. alert when `spot_sell` trades `<= -0.15%` below official parity).
  - `spread_lte`: alert when bank `spreadBps` narrows below a threshold (or exits weekend widening).
- Per-rule urgency mapping to `notify-hub` (`time_sensitive` for price breakouts, `normal` for spread/daily digest) + optional daily 09:30 CST summary push.

---

## 4. Phased Delivery Roadmap (Small, Focused PRs)

| Phase | Target PR Scope | Core Deliverables | Risk / Effort |
| --- | --- | --- | --- |
| **Phase 1 (M1)** | CFETS Parity + Core Analytics Engine + Same-Price Dedup | `cfets.ts` adapter + `0004` migration (`fx_reference_rates` + `monitor_rules.dedup_same_price` / `last_triggered_value`); `analytics.ts` upgrade (effective markup, parity deviation, skew, spot/cash spread, 30d spread regime, unit-normalized ranking); pre-insert 30d baseline fix; rule dialog `同价不重推` toggle. | Low–Med / PR #7 |
| **Phase 2 (M2)** | Spread Workbench UI + Chart v2 + Deferred UI Polish | Direction/amount/spot-cash/benchmark toggles in Spread section; parity comparison column; 30d spread percentile & weekend widening indicator; Chart modes (`牌价 / 点差 / 偏离`) + parity line + interactive crosshair; unified 30d low baseline bank; PR #6 UI nits (autofocus + dead CSS cleanup). | Med / PR #8 |
| **Phase 3 (M3)** | Rule Engine v2 + `notify-hub` Digest | `0005` migration adding `high_30d`, `parity_dev_*`, `spread_lte`; rule severity → `notify-hub` level mapping; optional 09:30 CST daily parity & best-rate digest. | Med / 1 PR |
| **Phase 4 (M4, Optional)** | More Banks + FX Cost Ledger + Custom Domain | CMB / ICBC / CCB adapters + customizable bank discount tiers; personal FX batch cost tracker (`fx_transactions` table); CSV export; Cloudflare Access + custom domain (`fx.logfoc.com`). | Low–Med / Modular |

---

## 5. Verification Strategy

- **Unit tests (TDD)**:
  - CFETS JSON parser (direct quotes like `USD/CNY`, 100-unit quotes like `100JPY/CNY`, inverted quotes if any, missing/holiday handling, fallback to `boc_conversion`).
  - Spread analytics edge cases: positive/negative parity deviation, asymmetric quote skew, `unit !== 100` normalization, cash penalty calculation, zero-variance Z-score (`std === 0`), insufficient sample guard (`< 2`).
  - Pre-insert 30d baseline breakout `pctChange` accuracy and new rule operators.
- **Live verification**:
  - Apply D1 migration remotely before/with merge, verify `/api/rates/latest` payload and CFETS parity sync via GitHub Actions, verify client bundle build and visual layout on desktop & mobile widths.
