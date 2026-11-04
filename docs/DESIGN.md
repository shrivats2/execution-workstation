# Design Note: Execution-Quality Workstation

## 1. Boundary & Module Ownership

| Concern | Owner | Notes |
| --- | --- | --- |
| Authoritative decimal arithmetic, causality rules, cost formulas, missing/conflict states | `packages/domain` (`@ew/domain`) | Zero runtime dependencies, zero I/O, zero wall-clock reads (`Date.now()` never called). |
| Schema migrations, fixture SHA-256 verification, DuckDB staging, Parquet materialization, HTTP REST serving | `apps/api` (`@ew/api`) | Queries Parquet files via DuckDB `read_parquet(...)` and delegates evaluation strictly to `@ew/domain`. |
| Interactive chart, keyboard-navigable order rail, benchmark switching, live rAF frame-time profiler | `apps/web` (`@ew/web`) | Formats API outputs; never reimplements cost or benchmark math client-side. |

## 2. Precision, Overflow, and Rounding Semantics

- **Failure case:** IEEE-754 binary floats introduce representation drift (e.g. `0.4 * 100 + 0.6 * 101` or `0.1 + 0.2`) and early intermediate rounding corrupts basis-point ratios when fill counts or quote denominators are non-dyadic.
- **Chosen behavior:** All authoritative quantities, prices, fees, and multipliers are parsed from decimal strings at the boundary into `ExactRational` (`bigint` numerator over positive `bigint` denominator, reduced by GCD in `packages/domain/src/decimal.ts`). Inputs are bounded to 38 total digits (`MAX_DECIMAL_DIGITS`) to prevent unbounded BigInt growth. Intermediate calculations remain exact rationals. Rounding occurs once at output formatting using symmetric Round-Half-Away-From-Zero (`formatFixed(2)` for display prices and bps; `formatExactOrMaxScale(8)` for audit quantities).
- **Alternative considered:** Fixed-scale `10^8` integer arithmetic (`BigInt` cents/satoshis). Rejected because intermediate divisions (`F = sumNotional / sumQty` and `priceCostBps = 10000 * s * (F - A) / A`) still need exact rational intermediate representation before final rounding to avoid truncation bias across multi-fill orders.

## 3. Causality & Observation-Order Semantics

- **Failure case:** An exchange quote emitted slightly before order submission (`eventTimeMs <= submissionTimeMs`) arrives over the wire *after* submission (`receiptTimeMs > submissionTimeMs`). Using `eventTimeMs` for arrival selection introduces future-information leakage, making arrival slippage look better or worse using prices the trader could not observe when acting.
- **Chosen behavior:** Clock basis is explicitly declared as `LOCAL_RECEIPT_UTC_MS` with `MILLISECOND` precision in each dataset manifest. Arrival benchmark selects the **last valid uncrossed quote** (`bid > 0`, `ask > 0`, `bid <= ask`) where `quote.receiptTimeMs <= order.submissionTimeMs`. Equal `receiptTimeMs` ties are broken deterministically by `ingestionSeq` ascending (with `quoteId` lexical tie-breaker as a final guard). Any quote with `receiptTimeMs > submissionTimeMs` and `eventTimeMs <= submissionTimeMs` is explicitly recorded in `excludedLateQuotes` so an operator can inspect why it was excluded.
- **Alternative considered:** Filtering quotes by `eventTimeMs <= submissionTimeMs` or using arrival-window interpolation. Rejected because `eventTimeMs` reflects venue matching-engine clocks rather than trader-observable gateway receipt state.

## 4. Interval Market VWAP Window Policy

- **Failure case:** Including pre-submission prints or post-trade market drift in the execution VWAP benchmark conflates pre-decision conditions or post-trade price impact with execution quality during the active window.
- **Chosen behavior:** Market interval VWAP includes only validated market prints with positive price and size where `order.submissionTimeMs <= trade.receiptTimeMs <= lastFillTimeMs` (inclusive). If an order has zero fills (`lastFillTimeMs === null`) or zero prints fall in the closed interval, the API/UI return `ZERO_FILLS` or `NO_ELIGIBLE_INTERVAL_PRINTS` rather than falling back to an adjacent window.
- **Alternative considered:** Expanding the window +/- 1 second when empty. Rejected because silent window expansion hides illiquid or partial intervals from reviewers.

## 5. Typed Missing, Stale, Conflicting, and Unsupported States

- **Failure case:** Silently dropping missing benchmarks, treating stale quotes as valid, summing duplicate fill deliveries, or mixing unconverted fee currencies produces plausible-looking but financially wrong bps numbers.
- **Chosen behavior:**
  - **Freshness boundary:** `quoteAgeMs = submissionTimeMs - arrivalQuote.receiptTimeMs`. Quotes with `quoteAgeMs <= maxQuoteAgeMs` are valid; `quoteAgeMs > maxQuoteAgeMs` emits `STALE_BENCHMARK_QUOTE` and marks arrival bps unavailable while preserving `fillAveragePrice` and `intervalVwap`.
  - **Identical repeated fills:** Same `(orderId, venueFillId)` with identical economic and timestamp fields is deduplicated idempotently and counted in `duplicateFillsIgnored`.
  - **Conflicting duplicate fill ID:** Same `venueFillId` with differing fields surfaces `CONFLICTING_DUPLICATE_ID`, sets order status to `CONFLICT`, and refuses to emit aggregated fill cost until resolved.
  - **Unsupported fee currency:** If `feeCurrency !== instrument.quoteCurrency` and no FX conversion schedule is declared, `priceCostBps` is still computed and displayed, while `feeCostBps` and `allInCostBps` are marked `Unavailable` with `UNSUPPORTED_FEE_CURRENCY`.
- **Alternative considered:** Rejecting the entire dataset on any single order anomaly or guessing an implicit 1:1 USD stablecoin parity for unknown fee assets. Rejected so clean orders remain inspectable alongside explicitly flagged degraded orders.

## 6. Storage, SQL Pushdown, and Replay Boundary (DuckDB + Parquet)

- **Chosen behavior:** Raw versioned JSONL fixtures + `manifest.json` are verified against canonical SHA-256 digests (`FILE:<name>` LF-normalized), validated row-by-row via `@ew/domain`, materialized via DuckDB `COPY ... TO ... (FORMAT PARQUET, COMPRESSION ZSTD)` into `data/parquet/<datasetId>/` (including `l2_snapshots.parquet`), and queried via **SQL predicate pushdown** (`WHERE venue = $1 AND instrument = $2`, `ROW_NUMBER() OVER (PARTITION BY c.cutoff_ms ORDER BY receipt_time_ms DESC, ingestion_seq DESC) WHERE rn <= 10`, closed-interval `receipt_time_ms BETWEEN submissionTimeMs AND lastFillTimeMs`, and `LIMIT 1500` chart window bounds). Schema migrations (`001_init.sql`..`003_l2_snapshots.sql`) persist in DuckDB (`workstation.duckdb`) so restarts preserve state and memory stays `O(order fills + window)` even on 100k+ row Parquet sessions.
- **Alternative considered:** Loading `SELECT * FROM read_parquet(...)` into Node memory and filtering in JavaScript. Replaced after identifying `O(N)` memory risk on full-day high-frequency Parquet captures.

## 7. Level-2 Depth Book-Walk & Non-Fill Rules

- **Chosen behavior:** When Level-2 order-book snapshots (`l2Snapshots`) exist on or before `submissionTimeMs`, `@ew/domain` walks resting levels (`asks` ascending for `BUY`, `bids` descending for `SELL`) using `ExactRational` to report counterfactual `bookWalkVwapPrice`, `bookWalkImpactVsArrivalBps`, `actualVsBookWalkBps`, `levelsConsumed`, and `depthExhausted`.
- **Non-claims:** The L2 walk is strictly a counterfactual sweep of visible resting depth at submission; it does not simulate passive queue priority, hidden/iceberg liquidity, or post-submission order book replenishment.

## 8. Interactive Charting & Custom Log Evaluation

- **Chosen behavior:** Uses TradingView `lightweight-charts` v5 (`createOptionsChart`) with two synchronized panes (Pane 0: Ask/Bid stepped quotes, post-trade dashed midpoint, reference price lines, fill/print/trap markers; Pane 1: execution & market print volume histogram), mousewheel zoom, drag-to-pan, and synchronized crosshair HUD.
- **Stateless custom upload (`POST /api/evaluate`):** Browser-uploaded `.json` or `.csv` logs are sent to Fastify, validated strictly via `validateDatasetAtBoundary`, and scored via `evaluateOrderExecution` so zero authoritative calculation logic is ever duplicated in React.
