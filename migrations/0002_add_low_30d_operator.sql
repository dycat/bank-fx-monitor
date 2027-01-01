-- Expand monitor_rules operator CHECK constraint to support 'low_30d' (30-day low alerts)
-- Safe table rebuild preserving all existing rows and indexes

CREATE TABLE IF NOT EXISTS monitor_rules_v2 (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  bank TEXT NOT NULL,
  currency TEXT NOT NULL,
  rate_field TEXT NOT NULL CHECK (rate_field IN ('spot_buy', 'cash_buy', 'spot_sell', 'cash_sell', 'middle_rate')),
  operator TEXT NOT NULL CHECK (operator IN ('gte', 'lte', 'pct_up', 'pct_down', 'low_30d')),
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

INSERT INTO monitor_rules_v2 (
  id, name, bank, currency, rate_field, operator, threshold,
  trigger_mode, cooldown_minutes, quiet_start, quiet_end, timezone,
  channel_ids, enabled, last_triggered_at, last_condition_met,
  created_at, updated_at
)
SELECT
  id, name, bank, currency, rate_field, operator, threshold,
  trigger_mode, cooldown_minutes, quiet_start, quiet_end, timezone,
  channel_ids, enabled, last_triggered_at, last_condition_met,
  created_at, updated_at
FROM monitor_rules;

DROP TABLE monitor_rules;
ALTER TABLE monitor_rules_v2 RENAME TO monitor_rules;

CREATE INDEX IF NOT EXISTS idx_monitor_rules_enabled_bank_currency
  ON monitor_rules (enabled, bank, currency);
