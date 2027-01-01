-- Expand notification_channels type CHECK constraint to support 'notify_hub'
-- Safe table rebuild preserving all existing rows; verified 0001_init.sql has no foreign keys or secondary indexes on notification_channels.

CREATE TABLE IF NOT EXISTS notification_channels_v2 (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('bark', 'smtp', 'notify_hub')),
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

INSERT INTO notification_channels_v2 (
  id, name, type, config_json, secret_ciphertext, secret_iv,
  enabled, last_tested_at, last_test_status, last_test_error,
  created_at, updated_at
)
SELECT
  id, name, type, config_json, secret_ciphertext, secret_iv,
  enabled, last_tested_at, last_test_status, last_test_error,
  created_at, updated_at
FROM notification_channels;

DROP TABLE notification_channels;
ALTER TABLE notification_channels_v2 RENAME TO notification_channels;
