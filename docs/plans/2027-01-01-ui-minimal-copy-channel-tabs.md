# Plan: Minimal UI Copy & Isolated Channel Setup Tabs

- **Status:** Implemented
- **Date:** 2027-01-01
- **Branch:** `feat/ui-minimal-copy-channel-tabs`

## UI Rule

> Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.

Recorded permanently in `AGENTS.md` at the repository root.

## Changes

1. **Remove redundant secondary text (`src/client/main.ts`)**
   - Removed `.brand-sub` tagline in topbar and subtitle lines under sections (focus currency, spread comparison, history chart, full comparison table, rules, channels, logs, login card).
   - Simplified empty states, status messages, rule form hints, and footnote copy so layout, typography, tags, and controls carry the meaning.
   - Removed redundant `凭据：已加密存储` row hint in the channels table and duplicate `(bps)` text in the spread comparison row.
   - Kept factual live data (e.g. live rate reference line in rule dialog, error messages, timestamps) and screen-reader accessible labels.

2. **Isolate channel settings in Add/Edit Channel dialog (`src/client/main.ts`, `src/client/styles.css`)**
   - Replaced the single mixed `<form>` containing hidden `notify_hub`, `bark`, and `smtp` sections with an accessible tablist (`role="tablist"`, `aria-selected`, keyboard arrow/Home/End navigation, underline indicator via `border-block-end` pseudo-element) when creating a channel.
   - Only the active channel's dedicated form fields are mounted inside `<div role="tabpanel">`, keeping per-channel configuration and secret drafts isolated (while sharing the common `name` and `enabled` fields across tabs) to prevent hidden-field leakage or validation conflicts.
   - Editing an existing channel shows only that channel's dedicated form with no type switcher.
   - Streamlined labels inside each channel panel (e.g. `notify-hub` HTTP URL input only renders when `HTTPS URL` mode is selected).
