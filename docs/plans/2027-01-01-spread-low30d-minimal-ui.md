# FX Spread Comparison, 30-Day Low Alerts & Minimalist Design System

- **Status**: Implemented (PR pending review)
- **Date**: 2027-01-01
- **Branch**: `feat/spread-compare-minimal-ui`

## 1. Current UI Audit & Identified Issues

1. **Missing native color-scheme negotiation**: `index.html` lacked `<meta name="color-scheme" content="light dark">` and `:root` lacked `color-scheme: light dark`, risking white flashes and mismatched native scrollbars/select controls in dark mode.
2. **Excessive container nesting ("card inception")**: Dashboard stacked 3 source cards above panels containing 3 quote cards each containing 2 shaded sub-boxes (3 nested border layers), pushing actual FX rates below the fold.
3. **Visual noise from competing saturated pills**: Multiple colored badges, solid-fill currency pills, a full-width colored savings banner, and bordered `<button>` elements inside every table `<th>` diluted hierarchy.
4. **Token inconsistency & inline styles**: `src/client/main.ts` contained ad-hoc inline `style="..."` rules; interactive controls had 5 different heights (`36px`, `38px`, `42px`, `44px`, `48px`).
5. **Tabular alignment & search re-render jitter**: Stripping trailing zeros (`665.4` vs `665.43`) broke vertical decimal alignment across banks; typing in the currency search box triggered full-app `renderApp()` re-paints.
6. **Missing decision metrics**: No explicit bid-ask spread comparison (`bps`, `%`, single-side / round-trip cost per 10,000 FX) and no 30-day low proximity indicator or alert rule operator.

## 2. Minimalist & Restrained Design System

- **Monochrome-first palette**: Achromatic neutral ink & hairline `1px` rules (`light-dark()` with `@media (prefers-color-scheme: dark)` fallback and Forced Colors Mode support). Zero drop shadows on content surfaces; elevation reserved strictly for modal `<dialog>` and toasts.
- **High-restraint semantic color**:
  - Primary CTA uses monochrome ink (`--ink`), not loud saturated fills.
  - Muted emerald (`--positive`) reserved strictly for best price / lowest spread / 30-day low signals (always paired with text/symbol, never color alone).
  - Muted crimson (`--negative`) reserved strictly for errors, destructive actions, and chart sell-line contrast.
- **Unified scale**: 4px spacing tokens, uniform control heights, balanced headings (`text-wrap: balance`), consistent fixed decimal formatting per currency (`tabular-nums`), zero inline styles in TypeScript.
- **Flattened hierarchy**:
  - Single-line compact source status strip directly under the header.
  - Subtle 30-day low alert strip when any monitored pair hits/approaches its 30-day sell low.
  - Unified hairline-divided 3-bank quote comparison matrix + dedicated **换汇点差对比** module + 30-day range bar (`30d低 —●——— 高`).
  - All-currency table with view switch (**牌价对比** / **点差与30日低点**) and targeted tbody re-rendering on search.

## 3. Feature Specifications

### 3.1 FX Spread Comparison (`src/shared/analytics.ts`)
- `bidAskSpread = spotSell - spotBuy`
- `mid = (spotBuy + spotSell) / 2`
- `spreadPct = ((spotSell - spotBuy) / mid) * 100`
- `spreadBps = spreadPct * 100`
- `oneWayCostPer10k = ((spotSell - spotBuy) / 2 / unit) * 10000` (RMB implicit spread cost per 10,000 foreign units)
- `roundTripCostPer10k = ((spotSell - spotBuy) / unit) * 10000`
- Cross-bank comparison ranks the lowest spread channel and calculates savings vs the widest-spread bank.

### 3.2 30-Day Low Indicator & `low_30d` Alert Operator
- **D1 Aggregation (`get30DayStats`)**: Single `GROUP BY bank, currency` query over the last 30 days computing `minSpotSell`, `maxSpotSell`, `minSpotBuy`, `maxSpotBuy`, `sampleCount`.
- **Proximity & Range**:
  - `pctAbove30dLow = ((spotSell - minSpotSell) / minSpotSell) * 100`
  - `rangePositionPct`: `0` at 30d low, `100` at 30d high
  - `isAt30dLow`: `sampleCount >= 2 && pctAbove30dLow <= 0.05` (prevents false "30-day low" alarms on a single bootstrap sample)
  - `isNear30dLow`: `sampleCount >= 2 && pctAbove30dLow <= 0.2`
- **Alert Rule Operator `low_30d`**:
  - Added via D1 migration `migrations/0002_add_low_30d_operator.sql`.
  - Condition triggers when `sampleCount >= 2` and `actualValue <= min30d * (1 + threshold / 100)` (e.g., `threshold = 0` triggers at/below 30-day low; `threshold = 0.2` triggers within 0.2% of 30-day low).
