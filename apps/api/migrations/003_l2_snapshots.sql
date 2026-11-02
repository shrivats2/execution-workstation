ALTER TABLE dataset_parquet_registry
  ADD COLUMN IF NOT EXISTS l2_snapshots_parquet VARCHAR;

ALTER TABLE dataset_parquet_registry
  ADD COLUMN IF NOT EXISTS l2_snapshot_count BIGINT DEFAULT 0;
