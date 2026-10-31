# Benchmark Results & Measurement Methodology

## Workload & Environment

- **Workload ID:** `busy-burst-5k` (`SIMULATED_BURST`, deterministic PRNG `seed=20261130`)
- **Commit Measured:** `16cce1c`
- **Fixture SHA-256 Digest:** `64dadac4d2cfb6ab08dd1d28be5de0af8af68037919c6255a2fe432fac8fb79f`
- **Event Mix:** 4,000 quotes + 1,000 market prints (5,000 total market updates) around parent order `ORD-BURST-TWAP` (10 fills) on `SIM_APEX_SPOT` / `SOL-USDC`
- **Machine:** Windows_NT 10.0.26300 (x64), AMD Ryzen 7 5800H with Radeon Graphics (16 logical cores), 13.86 GB RAM
- **Runtime:** Node.js `v22.13.1`, DuckDB (`@duckdb/node-api` `2.0.1-r.1`) over ZSTD-compressed Parquet
- **Browser:** Chromium `159.0.8154.6` (Playwright headless), viewport `1280x860`
- **Raw Measurements File:** [`benchmarks/results/latest.json`](../benchmarks/results/latest.json)

## How to Reproduce

```bash
pnpm build
pnpm bench
```

## Measured Distribution

### 1. API + DuckDB Parquet Drilldown Latency (`GET /api/datasets/busy-burst-5k/orders/ORD-BURST-TWAP`)
- **Protocol:** 1 warm-up call followed by 10 sequential HTTP requests against live Fastify + DuckDB `read_parquet(...)` + pure `@ew/domain` evaluation.
- **Raw Samples (ms):** `79.91, 71.81, 74.09, 66.27, 68.62, 69.72, 68.15, 67.97, 66.89, 66.98`
- **p50:** `68.15 ms`
- **p95:** `79.91 ms`
- **max:** `79.91 ms`

### 2. Browser Live Telemetry Replay (`requestAnimationFrame` Deltas)
- **Protocol:** 1 warm-up replay followed by 3 measured runs streaming all 5,000 updates (`4,000` quotes + `1,000` trades) via chunked Parquet API calls (`limit=1000`) and rendering live updates across ~90 `requestAnimationFrame` frames per run.
- **Median Update Rate:** `3,308 updates/sec`
- **Aggregate p50 Frame Time:** `16.70 ms`
- **Aggregate p95 Frame Time:** `16.70 ms`
- **Aggregate max Frame Time:** `16.80 ms`

> Note: Headless Chromium on a 60 Hz display compositor paces `requestAnimationFrame` at ~16.67 ms per vsync interval; `max = 16.80 ms` across 270 measured frames indicates zero dropped vsync frames during the 5,000-event replay.
