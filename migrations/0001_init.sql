-- Bank FX Monitor D1 Schema (Initial)
-- Additive, idempotent migration

CREATE TABLE IF NOT EXISTS fx_rates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bank TEXT NOT NULL,
  currency TEXT NOT NULL,
  currency_name TEXT NOT NULL,
  unit REAL NOT NULL DEFAULT 100,
  spot_buy REAL,
  cash_buy REAL,
  spot_sell REAL,
  cash_sell REAL,
  middle_rate REAL,
  published_at TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_fx_rates_bank_currency_fetched
  ON fx_rates (bank, currency, fetched_at DESC);

CREATE INDEX IF NOT EXISTS idx_fx_rates_fetched_at
  ON fx_rates (fetched_at DESC);

CREATE TABLE IF NOT EXISTS source_status (
  bank TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  last_attempt_at TEXT NOT NULL,
  last_success_at TEXT,
  last_published_at TEXT,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  row_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS notification_channels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('bark', 'smtp')),
  config_json TEXT NOT NULL,
  secret_ciphertext TEXT NOT NULL,
  secret_iv TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_tested_at TEXT,
  last_test_status TEXT,
  last_test_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS monitor_rules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  bank TEXT NOT NULL,
  currency TEXT NOT NULL,
  rate_field TEXT NOT NULL CHECK (rate_field IN ('spot_buy', 'cash_buy', 'spot_sell', 'cash_sell', 'middle_rate')),
  operator TEXT NOT NULL CHECK (operator IN ('gte', 'lte', 'pct_up', 'pct_down')),
  threshold REAL NOT NULL,
  trigger_mode TEXT NOT NULL DEFAULT 'cooldown' CHECK (trigger_mode IN ('cooldown', 'edge')),
  cooldown_minutes INTEGER NOT NULL DEFAULT 60,
  quiet_start TEXT,
  quiet_end TEXT,
  timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  channel_ids TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_triggered_at TEXT,
  last_condition_met INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_monitor_rules_enabled_bank_currency
  ON monitor_rules (enabled, bank, currency);

CREATE TABLE IF NOT EXISTS alert_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id TEXT NOT NULL,
  rule_name TEXT NOT NULL,
  channel_id TEXT,
  channel_name TEXT,
  bank TEXT NOT NULL,
  currency TEXT NOT NULL,
  rate_field TEXT NOT NULL,
  actual_value REAL NOT NULL,
  threshold REAL NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sent', 'failed', 'skipped_quiet')),
  error_message TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_alert_logs_created_at
  ON alert_logs (created_at DESC);
