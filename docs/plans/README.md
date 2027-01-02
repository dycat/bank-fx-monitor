# Plans Index

| Plan | Status | Snapshot Date | Summary |
| --- | --- | --- | --- |
| [Bank FX Monitor Worker Plan](./2027-01-01-bank-fx-monitor-plan.md) | Implemented | 2027-01-01 | Cloudflare Worker + D1 + Static Assets architecture for BOC, CIB, and CIB Global Life FX rate monitoring with Cloudflare Access auth and Bark/SMTP alerts. |
| [FX Spread, 30-Day Low & Minimalist UI Redesign](./2027-01-01-spread-low30d-minimal-ui.md) | Implemented | 2027-01-01 | UI audit, unified minimalist design system, FX bid-ask spread comparison, and 30-day low indicators/alerts (`low_30d`). |
| [Reuse `notify-hub` as a Notification Channel](./2027-01-01-notify-hub-channel.md) | Implemented | 2027-01-01 | Adds `notify_hub` channel type using Cloudflare Service Binding (`NOTIFY_HUB`) or HTTP push API to reuse Bark encryption, APNs, and message archiving. |
| [Minimal UI Copy & Isolated Channel Setup Tabs](./2027-01-01-ui-minimal-copy-channel-tabs.md) | Implemented | 2027-01-01 | Records the "let the layout do the explaining" UI rule, trims redundant secondary text, and isolates channel settings into separate tab panels. |
| [Bank FX Monitor v2.0 Major Upgrade Plan](./2027-01-02-v2-major-upgrade-plan.md) | Phase 1 Merged · Phase 2 In Review | 2027-01-02 | Major upgrade roadmap: CFETS central parity & composite mid-market benchmarking, directional effective markup, quote skew, spot/cash spread, historical spread percentile/Z-score, chart v2, and rule engine v2. |
| [Event-Driven PR Auto-Merge (Hybrid Option A)](./2027-01-02-event-driven-pr-auto-merge.md) | Implemented | 2027-01-02 | GitHub Actions event-driven squash merge on `pull_request_review` + `workflow_run` when Gemini App approves HEAD and CI passes, paired with Antigravity `pr-review-watcher` auto-fix fallback. |
