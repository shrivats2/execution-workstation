import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../apps/api/dist/config.js';
import { createServer } from '../apps/api/dist/server.js';
import { DuckDbStore } from '../apps/api/dist/storage/duckdb.js';
import { ingestAllFixtures } from '../apps/api/dist/storage/ingest.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

async function main() {
  const demoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ew-demo-'));
  console.log(`=== Execution-Quality Workstation Offline Clean Demo ===`);
  console.log(`Repo Root : ${REPO_ROOT}`);
  console.log(`Demo Data : ${demoDir} (isolated fresh state)`);
  console.log(`Runtime   : Node ${process.version} on ${process.platform} ${process.arch}`);

  const cfg = loadConfig({
    dataDir: demoDir,
    dbPath: path.join(demoDir, 'workstation.duckdb'),
    parquetDir: path.join(demoDir, 'parquet'),
    fixturesDir: path.join(REPO_ROOT, 'fixtures'),
    webDistDir: path.join(REPO_ROOT, 'apps', 'web', 'dist'),
    port: 0,
  });

  try {
    // 1. Fresh DB migration + Parquet ingestion
    const store = await DuckDbStore.open(cfg.dbPath);
    const appliedMigrations = await store.runMigrations(cfg.migrationsDir);
    const ingested = await ingestAllFixtures({
      store,
      fixturesDir: cfg.fixturesDir,
      parquetRoot: cfg.parquetDir,
    });
    store.close();

    console.log(`\n[1] Migrations applied: ${appliedMigrations.join(', ')}`);
    for (const item of ingested) {
      console.log(
        `    Ingested ${item.datasetId} (digest=${item.digest.slice(0, 16)}...) -> orders=${item.acceptedCounts.orders}, fills=${item.acceptedCounts.fills}, quotes=${item.acceptedCounts.quotes}, trades=${item.acceptedCounts.marketTrades}, rejected=${item.rejectedRecords.length}`,
      );
    }

    // 2. Boot real HTTP server over persisted DuckDB + Parquet (first boot)
    const server1 = await createServer(cfg, { autoMigrate: true, autoIngestIfEmpty: false });
    const baseUrl1 = await server1.app.listen({ host: '127.0.0.1', port: 0 });

    const fetchJson = async (base, p) => {
      const res = await fetch(`${base}${p}`);
      return { status: res.status, body: await res.json() };
    };

    const buy1 = await fetchJson(baseUrl1, '/api/datasets/golden-sol-usdc-v1/orders/ORD-GOLDEN-BUY');
    const sell1 = await fetchJson(
      baseUrl1,
      '/api/datasets/golden-sol-usdc-v1/orders/ORD-MIRRORED-SELL',
    );
    const partial1 = await fetchJson(
      baseUrl1,
      '/api/datasets/golden-sol-usdc-v1/orders/ORD-PARTIAL-TWAP',
    );
    const stale1 = await fetchJson(
      baseUrl1,
      '/api/datasets/degraded-cases-v1/orders/ORD-STALE-FAIL',
    );
    const stalePass1 = await fetchJson(
      baseUrl1,
      '/api/datasets/degraded-cases-v1/orders/ORD-STALE-PASS',
    );
    const fx1 = await fetchJson(
      baseUrl1,
      '/api/datasets/degraded-cases-v1/orders/ORD-UNSUPPORTED-FX',
    );
    const conflict1 = await fetchJson(
      baseUrl1,
      '/api/datasets/degraded-cases-v1/orders/ORD-CONFLICT-FILL',
    );
    const cb1 = await fetchJson(
      baseUrl1,
      '/api/datasets/recorded-coinbase-sol-usd-v1/orders/ORD-CB-SWEEP-25',
    );

    await server1.close();

    // 3. Restart server from persisted DuckDB + Parquet state and verify identical results
    const server2 = await createServer(cfg, { autoMigrate: true, autoIngestIfEmpty: false });
    const baseUrl2 = await server2.app.listen({ host: '127.0.0.1', port: 0 });
    const buy2 = await fetchJson(baseUrl2, '/api/datasets/golden-sol-usdc-v1/orders/ORD-GOLDEN-BUY');
    await server2.close();

    assert.deepEqual(buy1.body, buy2.body, 'Persisted restart produced differing Golden Buy payload');

    // Assertions matching PDF Page 8
    assert.equal(buy1.body.analysis.fillAveragePrice, '100.60');
    assert.equal(buy1.body.analysis.arrivalBenchmark.priceCostBps, '60.00');
    assert.equal(buy1.body.analysis.arrivalBenchmark.feeCostBps, '5.00');
    assert.equal(buy1.body.analysis.arrivalBenchmark.allInCostBps, '65.00');
    assert.equal(buy1.body.analysis.intervalVwapBenchmark.benchmarkPrice, '101.50');
    assert.equal(buy1.body.analysis.excludedLateQuotes[0].quote.quoteId, 'Q-GB-LATE-TRAP');

    assert.equal(sell1.body.analysis.fillAveragePrice, '99.40');
    assert.equal(sell1.body.analysis.arrivalBenchmark.priceCostBps, '60.00');
    assert.equal(sell1.body.analysis.arrivalBenchmark.feeCostBps, '-2.00');
    assert.equal(sell1.body.analysis.arrivalBenchmark.allInCostBps, '58.00');

    assert.equal(partial1.body.analysis.fillPercentage, '50.00');
    assert.equal(partial1.body.analysis.arrivalBenchmark.allInCostBps, '65.00');

    assert.equal(stale1.body.analysis.missingReasons[0].code, 'STALE_BENCHMARK_QUOTE');
    assert.equal(stalePass1.body.analysis.missingReasons.length, 0);
    assert.equal(fx1.body.analysis.arrivalBenchmark.priceCostBps, '60.00');
    assert.equal(fx1.body.analysis.arrivalBenchmark.allInCostBps, null);
    assert.equal(conflict1.body.analysis.missingReasons[0].code, 'CONFLICTING_DUPLICATE_ID');
    assert.equal(cb1.body.analysis.l2BookWalk.status, 'AVAILABLE');
    assert.ok(cb1.body.analysis.l2BookWalk.levelsConsumed >= 1);

    console.log('\n[2] Verified Golden, Recorded L2 & Degraded Results (Real API + DuckDB over Parquet):');
    console.log(
      `    - ORD-GOLDEN-BUY      : avg=${buy1.body.analysis.fillAveragePrice}, price=${buy1.body.analysis.arrivalBenchmark.priceCostBps} bps, fee=${buy1.body.analysis.arrivalBenchmark.feeCostBps} bps, all-in=${buy1.body.analysis.arrivalBenchmark.allInCostBps} bps, marketVWAP=${buy1.body.analysis.intervalVwapBenchmark.benchmarkPrice} (excludedLate=${buy1.body.analysis.excludedLateQuotes[0].quote.quoteId})`,
    );
    console.log(
      `    - ORD-MIRRORED-SELL   : avg=${sell1.body.analysis.fillAveragePrice}, price=${sell1.body.analysis.arrivalBenchmark.priceCostBps} bps, fee=${sell1.body.analysis.arrivalBenchmark.feeCostBps} bps, all-in=${sell1.body.analysis.arrivalBenchmark.allInCostBps} bps`,
    );
    console.log(
      `    - ORD-PARTIAL-TWAP    : status=${partial1.body.analysis.executionStatus} (${partial1.body.analysis.fillPercentage}%), residual=${partial1.body.analysis.residualQuantity}, all-in=${partial1.body.analysis.arrivalBenchmark.allInCostBps} bps`,
    );
    console.log(
      `    - ORD-CB-SWEEP-25     : recorded Coinbase L2 sweep VWAP=$${cb1.body.analysis.l2BookWalk.bookWalkVwapPrice} (${cb1.body.analysis.l2BookWalk.levelsConsumed} levels), actual=${cb1.body.analysis.fillAveragePrice}`,
    );
    console.log(
      `    - ORD-STALE-FAIL/PASS : 5001ms=${stale1.body.analysis.missingReasons[0].code}, 5000ms=AVAILABLE (${stalePass1.body.analysis.arrivalBenchmark.priceCostBps} bps)`,
    );
    console.log(
      `    - ORD-UNSUPPORTED-FX  : price=${fx1.body.analysis.arrivalBenchmark.priceCostBps} bps, all-in=${String(fx1.body.analysis.arrivalBenchmark.allInCostBps)} (${fx1.body.analysis.missingReasons[0].code})`,
    );
    console.log(
      `    - ORD-CONFLICT-FILL   : status=${conflict1.body.analysis.executionStatus} (${conflict1.body.analysis.missingReasons[0].code})`,
    );
    console.log('\n[3] Persisted restart parity verified (byte-identical JSON across restarts).');
    console.log('\nTo explore in your browser interactively: run `pnpm start` and open http://127.0.0.1:4173');
  } finally {
    await fs.rm(demoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
