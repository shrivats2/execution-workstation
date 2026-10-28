CREATE TABLE IF NOT EXISTS schema_migrations (
  version VARCHAR PRIMARY KEY,
  applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS datasets_manifest (
  dataset_id VARCHAR PRIMARY KEY,
  schema_version VARCHAR NOT NULL,
  title VARCHAR NOT NULL,
  description VARCHAR NOT NULL,
  provenance VARCHAR NOT NULL,
  source VARCHAR NOT NULL,
  source_license VARCHAR NOT NULL,
  session VARCHAR NOT NULL,
  venue VARCHAR NOT NULL,
  instrument_json VARCHAR NOT NULL,
  timestamp_precision VARCHAR NOT NULL,
  clock_basis VARCHAR NOT NULL,
  max_quote_age_ms BIGINT NOT NULL,
  digest_algorithm VARCHAR NOT NULL,
  digest_value VARCHAR NOT NULL,
  manifest_json VARCHAR NOT NULL,
  ingested_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS dataset_parquet_registry (
  dataset_id VARCHAR PRIMARY KEY,
  orders_parquet VARCHAR NOT NULL,
  fills_parquet VARCHAR NOT NULL,
  quotes_parquet VARCHAR NOT NULL,
  market_trades_parquet VARCHAR NOT NULL,
  order_count BIGINT NOT NULL,
  fill_count BIGINT NOT NULL,
  quote_count BIGINT NOT NULL,
  market_trade_count BIGINT NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ingestion_runs (
  run_id VARCHAR PRIMARY KEY,
  dataset_id VARCHAR NOT NULL,
  digest_value VARCHAR NOT NULL,
  status VARCHAR NOT NULL,
  accepted_orders BIGINT NOT NULL,
  accepted_fills BIGINT NOT NULL,
  accepted_quotes BIGINT NOT NULL,
  accepted_market_trades BIGINT NOT NULL,
  rejected_count BIGINT NOT NULL,
  error_code VARCHAR,
  error_message VARCHAR,
  started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at TIMESTAMP
);

CREATE TABLE IF NOT EXISTS rejected_records (
  run_id VARCHAR NOT NULL,
  dataset_id VARCHAR NOT NULL,
  record_type VARCHAR NOT NULL,
  record_id VARCHAR NOT NULL,
  row_index BIGINT NOT NULL,
  code VARCHAR NOT NULL,
  reason VARCHAR NOT NULL
);
