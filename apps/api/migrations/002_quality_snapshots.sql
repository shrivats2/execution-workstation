CREATE TABLE IF NOT EXISTS data_quality_snapshots (
  dataset_id VARCHAR PRIMARY KEY,
  duplicate_fills_ignored BIGINT NOT NULL,
  conflicting_fill_ids BIGINT NOT NULL,
  late_excluded_quotes BIGINT NOT NULL,
  missing_reason_orders BIGINT NOT NULL,
  computed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
