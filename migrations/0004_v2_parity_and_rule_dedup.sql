-- Bank FX Monitor v2.0 Phase 1:
-- 1. Add same-price alert deduplication setting & last_triggered_value tracking on monitor_rules
-- 2. Add fx_reference_rates table for CFETS official central parity & BOC conversion benchmarks

ALTER TABLE monitor_rules ADD COLUMN dedup_same_price INTEGER NOT NULL DEFAULT 1;
ALTER TABLE monitor_rules ADD COLUMN last_triggered_value REAL;

UPDATE monitor_rules
SET last_triggered_value = (
  SELECT actual_value
  FROM alert_logs
  WHERE alert_logs.rule_id = monitor_rules.id
    AND alert_logs.status = 'sent'
  ORDER BY alert_logs.id DESC
  LIMIT 1
)
WHERE last_triggered_at IS NOT NULL
  AND last_triggered_value IS NULL;

CREATE TABLE IF NOT EXISTS fx_reference_rates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL CHECK (source IN ('cfets_parity', 'boc_conversion')),
  currency TEXT NOT NULL,
  unit REAL NOT NULL DEFAULT 100,
  rate REAL NOT NULL,
  rate_date TEXT NOT NULL,
  published_at TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  UNIQUE (source, currency, rate_date)
);

CREATE INDEX IF NOT EXISTS idx_fx_ref_source_curr_date
  ON fx_reference_rates (source, currency, rate_date DESC);
