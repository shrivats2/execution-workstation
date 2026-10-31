# Incident & Failure Reproduction Report

This document traces three failure / causality cases through the real API, DuckDB/Parquet store, and workstation UI, along with operator remediation steps.

---

## Case 1: Late-Arriving Quote With Earlier Exchange Timestamp (`Q-GB-LATE-TRAP`)

### Symptom
During `ORD-GOLDEN-BUY` (`BUY 1.0 SOL` submitted at `T0 = 1764496800000` in `golden-sol-usdc-v1`), quote `Q-GB-LATE-TRAP` (`104.90 / 105.10`, midpoint `105.00`) carries an exchange timestamp `eventTimeMs = T0 - 5 ms` (5 ms *before* submission), yet reached the local gateway at `receiptTimeMs = T0 + 8 ms` (8 ms *after* submission).

If arrival selection erroneously used `eventTimeMs`, `A` would shift from `100.00` to `105.00`, flipping a `+60.00 bps` arrival loss into a bogus `-419.05 bps` gain.

### Reproduction
1. Run the offline clean demo (`pnpm build && pnpm demo`) or start the server (`pnpm start`) and open `http://127.0.0.1:4173`.
2. Open `ORD-GOLDEN-BUY` in `golden-sol-usdc-v1` (or query `GET /api/datasets/golden-sol-usdc-v1/orders/ORD-GOLDEN-BUY`).
3. Inspect:
   - `analysis.arrivalQuote.quoteId` = `Q-GB-ARRIVAL` (`midpoint = "100"`, `quoteAgeMs = 15`)
   - `analysis.arrivalBenchmark.priceCostBps` = `"60.00"`, `allInCostBps` = `"65.00"`
   - `analysis.excludedLateQuotes` contains `Q-GB-LATE-TRAP` (`reason: "ARRIVED_AFTER_SUBMISSION"`, `eventTimeDeltaMs: -5`, `receiptTimeDeltaMs: 8`).
   - In the UI: `Q-GB-LATE-TRAP` renders as a red diamond on the timeline chart and appears under **Raw Input Audit Trail -> Conflicts & Late** and **Quotes** (`EXCLUDED_LATE` badge).

---

## Case 2: Freshness Threshold Boundary (`STALE_BENCHMARK_QUOTE`) & Conflicting Fill ID (`CONFLICTING_DUPLICATE_ID`)

### Symptom
- `ORD-STALE-PASS` (`degraded-cases-v1`) is submitted `5000 ms` after `Q-DEG-BOUNDARY` (`maxQuoteAgeMs = 5000`): benchmark is **valid** (`priceCostBps = "60.00"`).
- `ORD-STALE-FAIL` (`degraded-cases-v1`) is submitted `5001 ms` after `Q-DEG-BOUNDARY` (1 ms past threshold): benchmark is rejected with typed error `STALE_BENCHMARK_QUOTE` and arrival costs become `null` / `Unavailable`.
- `ORD-CONFLICT-FILL` (`degraded-cases-v1`) receives two fills sharing `venueFillId = "F-CONFLICT-ID"` with differing prices (`100.00` vs `102.50`). The order transitions to `executionStatus = "CONFLICT"` with typed reason `CONFLICTING_DUPLICATE_ID` and refuses to emit blended cost numbers.

### Reproduction
1. Switch dataset selector in the UI to `degraded-cases-v1` (or run `pnpm demo`).
2. Select `ORD-STALE-FAIL`:
   - UI banner and API `missingReasons[0].code` both report `STALE_BENCHMARK_QUOTE` with `quoteAgeMs: 5001, maxQuoteAgeMs: 5000`.
3. Select `ORD-CONFLICT-FILL`:
   - UI banner and API report `CONFLICTING_DUPLICATE_ID` and list `differingFields: ["price"]` under **Conflicts & Late**.

### Operator Remediation / Service Restoration
1. **Stale quote investigation:** Inspect feed ingestion lag (`receiptTimeMs - eventTimeMs`) and upstream quote gaps on the session. Do **not** raise `maxQuoteAgeMs` post-hoc without re-versioning the manifest (`schemaVersion` / digest) so historical reports remain reproducible.
2. **Conflicting fill ID:** Query the raw venue execution report for `venueFillId = "F-CONFLICT-ID"` to determine whether one message was an amendment/bust without a new fill ID; emit a corrected fixture version with a new canonical SHA-256 digest and re-run `pnpm ingest -- --fresh`.
3. **Corrupt / tampered fixture recovery:** If a fixture fails ingest with `DIGEST_MISMATCH` or `UNSUPPORTED_SCHEMA_VERSION`, DuckDB aborts the ingestion transaction before updating `dataset_parquet_registry`, leaving previously verified Parquet snapshots intact.
