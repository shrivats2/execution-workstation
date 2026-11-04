# Companion Infrastructure Contract (Projects B & C Integration)

This repository implements **Project A (Execution-Quality Workstation)** from the trading infrastructure portfolio brief as a bounded vertical slice in TypeScript, React, Fastify, and DuckDB over Parquet.

For roles spanning low-latency market-data capture (**Project B · Rust**) and desk position/P&L reconciliation (**Project C · Go + PostgreSQL**), this workstation exposes clean boundaries so those systems can feed it directly without modifying calculation rules:

## 1. Tape & Order-Book Ingestion Contract (Project B -> Project A)

A Rust market-data recorder/replay service (Binance snapshot/diff + Kraken checksum) can export a session directory matching `manifest.json` (`schemaVersion: "1.0"`, `clockBasis: "LOCAL_RECEIPT_UTC_MS"`, `timestampPrecision: "MILLISECOND"`) plus:

- `quotes.jsonl`: Top-of-book L1 snapshots (`quoteId`, `venue`, `instrument`, `bidPrice`, `bidSize`, `askPrice`, `askSize`, `eventTimeMs`, `receiptTimeMs`, `ingestionSeq`)
- `market_trades.jsonl`: Public venue prints (`tradeId`, `venue`, `instrument`, `price`, `quantity`, `aggressorSide`, `eventTimeMs`, `receiptTimeMs`, `ingestionSeq`)
- `l2_snapshots.jsonl` *(optional)*: Multi-level depth snapshots (`snapshotId`, `venue`, `instrument`, `eventTimeMs`, `receiptTimeMs`, `ingestionSeq`, `bids[]`, `asks[]`)

Running `pnpm ingest -- --dataset <session-id>` validates rows via `@ew/domain`, verifies the canonical SHA-256 digest, and materializes ZSTD Parquet files queryable via DuckDB pushdown.

## 2. Authoritative Fills & Fee Attribution Contract (Project C -> Project A)

A Go reconciliation ledger exports reconciled parent orders (`orders.jsonl`) and deduplicated/attributed fills (`fills.jsonl` with explicit `orderId`, `venueFillId`, signed `feeAmount`, and `feeCurrency`) or posts them directly to `POST /api/evaluate` for pre-close execution forensics.
