# Bank FX Monitor (Cloudflare Worker) — Architecture & Implementation Plan

- **Status**: Implemented (PR pending review)
- **Date**: 2027-01-01
- **Stack**: Cloudflare Workers (`cf` + `@cloudflare/vite-plugin`), D1 (SQLite), Cron Triggers, Workers Static Assets, TypeScript, Vanilla CSS + Vite SPA

## 1. Goals & Scope

Build a self-hosted bank foreign exchange (结售汇牌价) monitoring application deployed on a single Cloudflare Worker:

1. **Supported Bank Sources**:
   - **中国银行 (`boc`)**: Live FX table from `https://www.bankofchina.com/sourcedb/whpj/enindex_1619.html` (with Chinese names in `data-currency` and ISO codes in cells; fallback-ready parser).
   - **兴业银行 (`cib`)**: Live FX JSON from `https://personalbank.cib.com.cn/pers/main/pubinfo/ifxQuotationQuery/list` (session cookie + timestamp fetched from `ifxQuotationQuery.do`).
   - **兴业寰宇人生卡 (`cib_global`)**: Derived from `cib` retail FX rates using CIB's official 50% spread discount policy (`优惠后买入价 = 中间价 - 50% × (中间价 - 买入价)`, `优惠后卖出价 = 中间价 + 50% × (卖出价 - 中间价)`, where `中间价 = (现汇买入价 + 现汇卖出价) / 2`).
2. **Authentication**:
   - **Primary**: **Cloudflare Access** JWT validation on `Cf-Access-Jwt-Assertion` (fallback `CF_Authorization` cookie) against `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs` (JWKS cached in-memory with `kid` lookup + `iss`/`aud`/`exp`/`nbf` verification).
   - **Optional Built-in Login**: Admin password login (`ADMIN_PASSWORD` secret + signed `HttpOnly; Secure; SameSite=Strict` session cookie via Web Crypto HMAC-SHA256) so local development and `*.workers.dev` deployments without Access still enforce authentication.
   - **Fail Closed**: When neither Cloudflare Access (`CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD`) nor `ADMIN_PASSWORD` is configured in production, protected routes reject requests with `503 Auth Not Configured` unless explicit `DEV_AUTH_BYPASS=true` is set for local dev.
3. **Web Dashboard & Management UI**:
   - Live FX quote cards & multi-bank comparison table highlighting best settlement (`现汇买入价` max) and best purchase (`现汇卖出价` min) rates per currency.
   - Unit display toggle (`100 外币` vs `1 外币`) and interactive SVG/Canvas historical rate chart with overlaid alert threshold lines (`24H / 7D / 30D / 90D`).
   - Monitoring rule CRUD (bank, currency, rate field, operator, threshold, cooldown / edge-trigger mode, quiet hours, bound channels).
   - Notification channel CRUD (Bark & SMTP) with masked secrets and live **Send Test** diagnostics.
   - Alert delivery & source health logs.
4. **Notification Channels**:
   - **Bark**: Official (`https://api.day.app`) and self-hosted Bark servers via `POST {serverUrl}/push` JSON payload.
   - **SMTP**: Cloudflare Workers native TCP Socket (`cloudflare:sockets`) via `worker-mailer` over **port 465 (SMTPS implicit TLS)** or **port 587 (STARTTLS)**. Port `25` is explicitly rejected because Cloudflare Workers blocks outbound port 25.

## 2. Data Model (Cloudflare D1)

Migrations live in `migrations/0001_init.sql`:

- `fx_rates`: Historical FX snapshots (`bank`, `currency`, `currency_name`, `unit`, `spot_buy`, `cash_buy`, `spot_sell`, `cash_sell`, `middle_rate`, `published_at`, `fetched_at`). Writes use change-detection against the latest row per `(bank, currency)` to minimize D1 storage/writes; daily Cron prunes rows older than `RETENTION_DAYS` (default 90).
- `source_status`: Per-source health heartbeat (`bank` PK, `status`, `last_attempt_at`, `last_success_at`, `last_published_at`, `latency_ms`, `last_error`, `row_count`).
- `monitor_rules`: User alert rules (`id`, `name`, `bank`, `currency`, `rate_field`, `operator`, `threshold`, `trigger_mode`, `cooldown_minutes`, `quiet_start`, `quiet_end`, `timezone`, `channel_ids`, `enabled`, `last_triggered_at`, `last_condition_met`, `created_at`, `updated_at`).
- `notification_channels`: Bark and SMTP endpoints (`id`, `name`, `type`, `config_json`, `secret_ciphertext`, `secret_iv`, `enabled`, `last_tested_at`, `last_test_status`, `last_test_error`, `created_at`, `updated_at`).
- `alert_logs`: Delivery & trigger audit log (`id`, `rule_id`, `rule_name`, `channel_id`, `channel_name`, `bank`, `currency`, `rate_field`, `actual_value`, `threshold`, `status`, `error_message`, `created_at`).

## 3. Security & Reliability Design

- **At-rest secret encryption**: Bark device keys and SMTP passwords are encrypted with AES-256-GCM using `ENCRYPTION_KEY` (Workers Secret) via Web Crypto before storing in D1. API responses never return plaintext secrets.
- **Sanity guards against false alerts**: Parsed rates must be finite positive numbers; single-poll jumps > 25% against the previous valid quote are rejected as parser anomalies rather than triggering false `<=` or `>=` alerts.
- **Observability**: `observability: { enabled: true, traces: { enabled: true } }` enabled in `cloudflare.config.ts` with structured JSON logs (never logging secrets or tokens).

## 4. Implementation Milestones

1. **Scaffold & Schema**: `cloudflare.config.ts`, `vite.config.ts`, `package.json`, `migrations/0001_init.sql`, shared types.
2. **Domain Logic (TDD)**:
   - BOC HTML parser + CIB JSON parser + CIB Global Life 50% spread calculator.
   - Rule evaluation engine (operators, cooldown, edge-trigger, quiet hours, timezone handling).
   - AES-GCM secret crypto + Bark notifier + SMTP notifier (with port-25 guard).
   - Auth verifier (Cloudflare Access RS256 JWKS + signed session cookie fallback).
3. **Worker API & Cron Orchestrator**: Hono API routes + token-authenticated `POST /api/cron/sync` (`CRON_SECRET`) triggered every 5 minutes via `.github/workflows/sync.yml` (avoids Cloudflare Free Tier 5-cron account cap while also preserving `scheduled()` compatibility for Paid plans).
4. **Web Dashboard & Settings SPA**: Semantic HTML + Vanilla CSS + interactive chart + accessible dialogs/forms/tables.
5. **Verification & PR**: Unit tests (`vitest`), TypeScript check (`tsc --noEmit`), production build (`cf build`), push branch & open PR.
