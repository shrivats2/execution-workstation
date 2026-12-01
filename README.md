# Execution-Quality Workstation

Full-stack execution-cost forensic workstation built with **TypeScript, React, Fastify (Node API), and DuckDB over Parquet**. A trader or reviewer can open an order from a bundled offline session without logging in or uploading files, inspect arrival midpoint vs. market interval VWAP costs, trace every number to exact decimal inputs, and audit missing, stale, or conflicting records.

## Quickstart (Clean Checkout)

### Prerequisites
- **Node.js** `>= 22.0.0` (tested on `v22.13.1`)
- **pnpm** `9.15.5`
- **Shell assumption:** Commands below run identically in Bash/Zsh or PowerShell (`pnpm` scripts invoke cross-platform Node/Vite/Vitest/Playwright CLIs).

### Install, Build, Test, and Run the Offline Demo

```bash
# 1. Locked dependency install & Playwright Chromium setup
pnpm install --frozen-lockfile
pnpm exec playwright install chromium

# 2. Static checks, build, and automated verification (no network required after install)
pnpm typecheck
pnpm lint
pnpm build
pnpm test
pnpm demo
pnpm test:e2e
```

### Launch Interactive Workstation UI

```bash
pnpm start
# Open http://127.0.0.1:4173 in your browser
```

On startup, if `data/workstation.duckdb` does not exist yet, the server automatically runs SQL migrations (`apps/api/migrations/`), verifies SHA-256 fixture digests, materializes ZSTD Parquet files under `data/parquet/`, and serves both the API and built React UI from `http://127.0.0.1:4173`.

To explicitly reset and run migrations or ingest from CLI:
```bash
pnpm migrate -- --fresh
pnpm ingest -- --fresh
```

---

## Architecture & Module Boundaries

- **`packages/domain` (`@ew/domain`)** — Pure TypeScript trade-cost engine with zero runtime dependencies, zero I/O, and zero wall-clock calls. Parses exact decimal inputs into `ExactRational` (`BigInt` numerator/denominator) to eliminate binary float drift, computes Arrival Midpoint, Interval Market VWAP, and counterfactual Level-2 Depth Book-Walks (`evaluateL2BookWalk`), and rounds once at formatting boundaries.
- **`apps/api` (`@ew/api`)** — DuckDB + Parquet persistence and Fastify HTTP server. Validates incoming records at the boundary, exports normalized Parquet tables (`orders.parquet`, `fills.parquet`, `quotes.parquet`, `market_trades.parquet`, `l2_snapshots.parquet`), uses SQL predicate pushdown (`ROW_NUMBER()` per cutoff timestamp and bounded closed-interval scans) over `read_parquet(...)`, exposes `POST /api/evaluate` for stateless custom logs, and delegates all arithmetic to `@ew/domain`.
- **`apps/web` (`@ew/web`)** — React + TypeScript workstation UI featuring keyboard-navigable parent orders (`↑`/`↓` + `Enter`), benchmark switching (`Arrival Midpoint` vs `Interval Market VWAP`), TradingView `lightweight-charts` v5 multi-pane synchronized price & volume chart (drag-pan, wheel-zoom, crosshair HUD, distinct post-trade/fill/trap layers), Level-2 depth book-walk table, browser drag-and-drop custom log upload modal, and live rAF burst profiler.

Further documentation:
- [`docs/DESIGN.md`](docs/DESIGN.md) — Precision, causality, DuckDB SQL pushdown, L2 book-walk, missing/conflict policy, and alternatives considered.
- [`docs/INCIDENT_REPORT.md`](docs/INCIDENT_REPORT.md) — Reproducible trace of late-arriving out-of-order quote trap, stale boundary failure, and conflicting fill ID.
- [`docs/BENCHMARK.md`](docs/BENCHMARK.md) — Measured API and browser frame-time distributions for `busy-burst-5k`.
- [`docs/COMPANION_CONTRACT.md`](docs/COMPANION_CONTRACT.md) — Ingestion & reconciliation schema contract for companion Rust (Project B) and Go (Project C) services.

---

## Bundled Fixtures & SHA-256 Digests

Datasets include hand-audited golden math, degraded boundary tests, a PRNG 5k burst, and a **real public Coinbase Exchange `SOL-USD` L2 capture** (`scripts/record-public-capture.mjs` can re-record fresh public data anytime; all tests and demos run 100% offline against the verified snapshots).

| Dataset ID | Provenance | Counts (Ord / Fill / Quote / Trade / L2) | Canonical SHA-256 Digest |
| --- | --- | --- | --- |
| `golden-sol-usdc-v1` | `HAND_AUDITED_FIXTURE` | `4 / 8 / 18 / 9 / 0` | `97ae9203303794f739ef2610af539dc454e232b1f5d5a044c2237cbe636d6adc` |
| `degraded-cases-v1` | `SYNTHETIC_FIXTURE` | `7 / 7 / 2 / 2 / 0` | `db48c82e9753d4d34059a35c955cd81ac3c9e92522027c849703870ce885248e` |
| `busy-burst-5k` | `SIMULATED_BURST` | `1 / 10 / 4000 / 1000 / 0` | `64dadac4d2cfb6ab08dd1d28be5de0af8af68037919c6255a2fe432fac8fb79f` |
| `recorded-coinbase-sol-usd-v1` | `RECORDED_CAPTURE` | `2 / 4 / 16 / 48 / 16` | `5858a189a70bc1c5c9a3069b3d40521672184f2e7119c0d79f733059c0cac830` |

---

## Acceptance Verification Summary

- **Golden Buy (`ORD-GOLDEN-BUY`):** `0.4 @ 100` + `0.6 @ 101`, arrival `100.00`, fee `+0.05 USDC` -> Fill average `100.60`, price cost `+60.00 bps`, fee `+5.00 bps`, all-in `+65.00 bps`, market interval VWAP `101.50` (`-88.67 bps` vs VWAP — beats market average while losing to arrival). Late quote `Q-GB-LATE-TRAP` (`eventTime = -5 ms`, `receiptTime = +8 ms`) is excluded and surfaced in `excludedLateQuotes`.
- **Mirrored Sell (`ORD-MIRRORED-SELL`):** `0.4 @ 100` + `0.6 @ 99`, arrival `100.00`, rebate `0.02 USDC` (`-0.02`) -> Fill average `99.40`, price cost `+60.00 bps`, fee `-2.00 bps`, all-in `+58.00 bps`.
- **Partial Execution (`ORD-PARTIAL-TWAP`):** Requested `2`, filled `1` (`50.00%`, residual `1`) -> benchmark still evaluates executed `Q = 1` (`100.60`, `+65.00 bps`).
- **Degraded & Boundary States (`degraded-cases-v1`):** Freshness boundary `5000 ms` passes vs `5001 ms` (`STALE_BENCHMARK_QUOTE`); `MISSING_BENCHMARK_QUOTE`; `ZERO_FILLS`; `NO_ELIGIBLE_INTERVAL_PRINTS`; `UNSUPPORTED_FEE_CURRENCY` (displays `+60.00 bps` price cost while marking all-in cost `Unavailable`); `CONFLICTING_DUPLICATE_ID` (`CONFLICT` status).

## Known Limitations

- Each bundled dataset covers one spot instrument on one venue. All-in cost is unavailable when a fee is charged in a currency other than the quote currency.
- The [Coinbase SOL-USD session](fixtures/recorded-coinbase-sol-usd-v1/manifest.json) pairs recorded public trades and Level-2 snapshots with synthetic parent orders and fills. The other datasets use hand-authored or generated market data.
- The Level-2 book-walk estimates the price of taking displayed liquidity from the latest eligible snapshot. Queue position, hidden liquidity and price changes between snapshots are outside the model.
