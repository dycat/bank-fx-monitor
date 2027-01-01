# Plan: Reuse `notify-hub` as a Notification Channel

- **Status:** Implemented
- **Date:** 2027-01-01
- **Branch:** `feat/notify-hub-channel`

## Context & Goal

The account already runs a separate Cloudflare Worker (`notify-hub`) that provides:
- `POST /api/v1/push` and `POST /api/v1/push/:topic` (Bearer token auth with `push` scope)
- Outbound dispatch via **Bark** (AES payload encryption, sensitive-topic masking on public `api.day.app`) and **APNs**
- Multi-device routing, notification levels (`time_sensitive` / `normal` / `silent` / `sync_only`), and message archiving in D1
- Optional synchronous dispatch feedback via `?wait=true`

Rather than duplicating Bark encryption, APNs JWT handling, and device routing in `bank-fx-monitor`, we integrate `notify-hub` as a first-class `notify_hub` notification channel while keeping outbound SMTP in `bank-fx-monitor` (`notify-hub` only handles inbound email ingestion).

## Architecture

1. **Service Binding (`cloudflare.config.ts`, `src/worker/env.ts`)**
   - Declare `NOTIFY_HUB: bindings.worker({ worker: "notify-hub" })` so same-account delivery stays on Cloudflare's internal network with zero public endpoint dependency.
   - Keep `NOTIFY_HUB?: Fetcher` optional in `WorkerEnv` for unit tests and local dev.
2. **D1 Migration (`migrations/0003_add_notify_hub_channel.sql`)**
   - Rebuild `notification_channels` to expand `CHECK (type IN ('bark', 'smtp', 'notify_hub'))`.
   - Verified `0001_init.sql` has no foreign keys or secondary indexes referencing `notification_channels`.
3. **Notifier (`src/worker/notifiers/notifyHub.ts`)**
   - Supports `service_binding` (default, via `env.NOTIFY_HUB.fetch("https://notify-hub.internal/api/v1/push/{topic}")`) and `http` (explicit public URL with SSRF loopback/local host validation).
   - Sends `Authorization: Bearer <pushToken>` (stored AES-256-GCM encrypted in `notification_channels`) and JSON fields matching `notify-hub`'s `handlePush` contract (`topic`, `topic_name`, `subtopic`, `title`, `body`, `url`, `level`).
   - When `waitForDispatch` is enabled (default `true`), passes `?wait=true` and surfaces downstream errors when `dispatch.total > 0 && dispatch.sent === 0 && dispatch.failed > 0`.
4. **API & UI (`src/worker/index.ts`, `src/worker/engine/sync.ts`, `src/client/main.ts`)**
   - Extend `validateChannelPayload` and `dispatchToChannel` for `notify_hub`.
   - Keep existing minimalist dialog/table styles; add `notify-hub` channel option with Service Binding / HTTP mode switch, topic, display name, encrypted push token, level selector, and wait-for-dispatch toggle.

## Rollout Checklist

0. **Prerequisite:** Ensure the target `notify-hub` Worker already exists in the same Cloudflare account before deploying (because `cloudflare.config.ts` declares a strong Service Binding `NOTIFY_HUB`).
1. Apply `migrations/0003_add_notify_hub_channel.sql` to remote D1 `bank-fx-monitor-db`.
2. Merge PR and wait for Cloudflare Workers Builds deployment (adds `NOTIFY_HUB` Service Binding).
3. In `notify-hub`, create a `push`-scoped credential bound to topic `fx-monitor` (or wildcard/allowlist containing `fx-monitor`).
4. In Bank FX Monitor → 推送通道 → 新增通道 → 选择 **notify-hub** → 保持「Cloudflare Service Binding」→ 填入 Push Token → 点击「测试推送」验证端到端送达。
