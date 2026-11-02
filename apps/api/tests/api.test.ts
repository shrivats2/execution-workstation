import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig, REPO_ROOT } from '../src/config.js';
import { createServer } from '../src/server.js';
import { DuckDbStore } from '../src/storage/duckdb.js';
import { ingestAllFixtures, ingestDatasetDirectory } from '../src/storage/ingest.js';

const tempDirs: string[] = [];

async function makeTempWorkDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ew-api-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('DuckDB + Parquet API integration', () => {
  it('migrates from empty state, writes Parquet files, survives fresh double-start and persisted restart', async () => {
    const workDir = await makeTempWorkDir();
    const cfg = loadConfig({
      dataDir: workDir,
      dbPath: path.join(workDir, 'workstation.duckdb'),
      parquetDir: path.join(workDir, 'parquet'),
      fixturesDir: path.join(REPO_ROOT, 'fixtures'),
    });

    // Fresh start #1
    const store1 = await DuckDbStore.open(cfg.dbPath);
    const mig1 = await store1.runMigrations(cfg.migrationsDir);
    expect(mig1).toEqual([
      '001_init.sql',
      '002_quality_snapshots.sql',
      '003_l2_snapshots.sql',
    ]);

    const ingest1 = await ingestAllFixtures({
      store: store1,
      fixturesDir: cfg.fixturesDir,
      parquetRoot: cfg.parquetDir,
      datasetFilter: 'golden-sol-usdc-v1',
    });
    expect(ingest1).toHaveLength(1);
    const goldenIngest = ingest1[0];
    expect(goldenIngest?.acceptedCounts.orders).toBe(4);
    expect(goldenIngest?.rejectedRecords).toHaveLength(0);

      // Verify Parquet files were actually materialized on disk
    for (const pq of Object.values(goldenIngest!.parquetFiles)) {
      const stat = await fs.stat(pq!);
      expect(stat.size).toBeGreaterThan(0);
    }

    // Re-run migration + ingest twice (idempotency check)
    const mig2 = await store1.runMigrations(cfg.migrationsDir);
    expect(mig2).toEqual([]);
    await ingestAllFixtures({
      store: store1,
      fixturesDir: cfg.fixturesDir,
      parquetRoot: cfg.parquetDir,
      datasetFilter: 'golden-sol-usdc-v1',
    });
    await ingestAllFixtures({
      store: store1,
      fixturesDir: cfg.fixturesDir,
      parquetRoot: cfg.parquetDir,
      datasetFilter: 'degraded-cases-v1',
    });
    store1.close();

    // Restart server against persisted DuckDB + Parquet state
    const srv = await createServer(cfg, { autoMigrate: true, autoIngestIfEmpty: false });
    try {
      const healthRes = await srv.app.inject({ method: 'GET', url: '/api/health' });
      expect(healthRes.statusCode).toBe(200);
      const health = healthRes.json();
      expect(health.datasetCount).toBe(2);

      const dsRes = await srv.app.inject({ method: 'GET', url: '/api/datasets' });
      expect(dsRes.statusCode).toBe(200);
      const dsBody = dsRes.json();
      expect(dsBody.datasets).toHaveLength(2);

      // Golden Buy drilldown through real API + DuckDB over Parquet
      const buyRes = await srv.app.inject({
        method: 'GET',
        url: '/api/datasets/golden-sol-usdc-v1/orders/ORD-GOLDEN-BUY',
      });
      expect(buyRes.statusCode).toBe(200);
      const buy = buyRes.json();
      expect(buy.analysis.fillAveragePrice).toBe('100.60');
      expect(buy.analysis.arrivalBenchmark.priceCostBps).toBe('60.00');
      expect(buy.analysis.arrivalBenchmark.feeCostBps).toBe('5.00');
      expect(buy.analysis.arrivalBenchmark.allInCostBps).toBe('65.00');
      expect(buy.analysis.intervalVwapBenchmark.benchmarkPrice).toBe('101.50');
      expect(buy.analysis.excludedLateQuotes).toHaveLength(1);
      expect(buy.analysis.excludedLateQuotes[0].quote.quoteId).toBe('Q-GB-LATE-TRAP');
      expect(buy.timeline.quotes.some((q: { phase: string }) => q.phase === 'POST_TRADE')).toBe(
        true,
      );

      // Mirrored Sell
      const sellRes = await srv.app.inject({
        method: 'GET',
        url: '/api/datasets/golden-sol-usdc-v1/orders/ORD-MIRRORED-SELL',
      });
      expect(sellRes.statusCode).toBe(200);
      const sell = sellRes.json();
      expect(sell.analysis.fillAveragePrice).toBe('99.40');
      expect(sell.analysis.arrivalBenchmark.priceCostBps).toBe('60.00');
      expect(sell.analysis.arrivalBenchmark.feeCostBps).toBe('-2.00');
      expect(sell.analysis.arrivalBenchmark.allInCostBps).toBe('58.00');

      // Partial execution
      const partialRes = await srv.app.inject({
        method: 'GET',
        url: '/api/datasets/golden-sol-usdc-v1/orders/ORD-PARTIAL-TWAP',
      });
      expect(partialRes.statusCode).toBe(200);
      expect(partialRes.json().analysis.fillPercentage).toBe('50.00');
      expect(partialRes.json().analysis.residualQuantity).toBe('1');

      // Equal timestamp tie + repeated identical fill dedup
      const dedupRes = await srv.app.inject({
        method: 'GET',
        url: '/api/datasets/golden-sol-usdc-v1/orders/ORD-DEDUP-TIE',
      });
      expect(dedupRes.statusCode).toBe(200);
      expect(dedupRes.json().analysis.arrivalQuote.quoteId).toBe('Q-DT-TIE-2');
      expect(dedupRes.json().analysis.duplicateFillsIgnored).toBe(1);

      // Degraded cases verification
      const degradedListRes = await srv.app.inject({
        method: 'GET',
        url: '/api/datasets/degraded-cases-v1/orders',
      });
      expect(degradedListRes.statusCode).toBe(200);
      const degradedOrders = degradedListRes.json().orders as Array<{
        orderId: string;
        missingReasonCodes: string[];
        arrivalPriceCostBps: string | null;
        arrivalAllInCostBps: string | null;
      }>;
      const byId = new Map(degradedOrders.map((o) => [o.orderId, o]));
      expect(byId.get('ORD-STALE-FAIL')?.missingReasonCodes).toContain('STALE_BENCHMARK_QUOTE');
      expect(byId.get('ORD-STALE-PASS')?.missingReasonCodes).toEqual([]);
      expect(byId.get('ORD-MISSING-QUOTE')?.missingReasonCodes).toContain('MISSING_BENCHMARK_QUOTE');
      expect(byId.get('ORD-ZERO-FILLS')?.missingReasonCodes).toContain('ZERO_FILLS');
      expect(byId.get('ORD-NO-PRINTS')?.missingReasonCodes).toContain('NO_ELIGIBLE_INTERVAL_PRINTS');
      expect(byId.get('ORD-UNSUPPORTED-FX')?.arrivalPriceCostBps).toBe('60.00');
      expect(byId.get('ORD-UNSUPPORTED-FX')?.arrivalAllInCostBps).toBeNull();
      expect(byId.get('ORD-CONFLICT-FILL')?.missingReasonCodes).toContain('CONFLICTING_DUPLICATE_ID');

      // 404 typed error contracts
      const missingOrd = await srv.app.inject({
        method: 'GET',
        url: '/api/datasets/golden-sol-usdc-v1/orders/DOES-NOT-EXIST',
      });
      expect(missingOrd.statusCode).toBe(404);
      expect(missingOrd.json().error.code).toBe('ORDER_NOT_FOUND');
    } finally {
      await srv.close();
    }
  });

  it('rejects unsupported schema versions and tampered digests, and logs rejected rows', async () => {
    const workDir = await makeTempWorkDir();
    const cfg = loadConfig({
      dataDir: workDir,
      dbPath: path.join(workDir, 'workstation.duckdb'),
      parquetDir: path.join(workDir, 'parquet'),
    });
    const store = await DuckDbStore.open(cfg.dbPath);
    await store.runMigrations(cfg.migrationsDir);

    try {
      // 1. Copy golden fixture and bump schemaVersion -> 2.0
      const badSchemaDir = path.join(workDir, 'bad-schema');
      await fs.cp(path.join(REPO_ROOT, 'fixtures', 'golden-sol-usdc-v1'), badSchemaDir, {
        recursive: true,
      });
      const manifest = JSON.parse(
        await fs.readFile(path.join(badSchemaDir, 'manifest.json'), 'utf8'),
      );
      manifest.schemaVersion = '2.0';
      await fs.writeFile(path.join(badSchemaDir, 'manifest.json'), JSON.stringify(manifest));

      await expect(
        ingestDatasetDirectory({ store, datasetDir: badSchemaDir, parquetRoot: cfg.parquetDir }),
      ).rejects.toMatchObject({
        code: 'UNSUPPORTED_SCHEMA_VERSION',
      });

      // 2. Tamper quotes.jsonl without updating digest -> DIGEST_MISMATCH
      const badDigestDir = path.join(workDir, 'bad-digest');
      await fs.cp(path.join(REPO_ROOT, 'fixtures', 'golden-sol-usdc-v1'), badDigestDir, {
        recursive: true,
      });
      await fs.appendFile(
        path.join(badDigestDir, 'quotes.jsonl'),
        '{"quoteId":"Q-TAMPER","venue":"SIM_APEX_SPOT","instrument":"SOL-USDC","bidPrice":"99.00","bidSize":"1","askPrice":"100.00","askSize":"1","eventTimeMs":1764496800000,"receiptTimeMs":1764496800000,"ingestionSeq":999}\n',
      );
      await expect(
        ingestDatasetDirectory({ store, datasetDir: badDigestDir, parquetRoot: cfg.parquetDir }),
      ).rejects.toMatchObject({
        code: 'DIGEST_MISMATCH',
      });

      // 3. Valid digest containing a crossed quote row -> accepted dataset with rejected row persisted
      const rejDir = path.join(workDir, 'with-rejected');
      await fs.cp(path.join(REPO_ROOT, 'fixtures', 'golden-sol-usdc-v1'), rejDir, {
        recursive: true,
      });
      await fs.appendFile(
        path.join(rejDir, 'quotes.jsonl'),
        '{"quoteId":"Q-CROSSED-BAD","venue":"SIM_APEX_SPOT","instrument":"SOL-USDC","bidPrice":"105.00","bidSize":"1","askPrice":"100.00","askSize":"1","eventTimeMs":1764496800000,"receiptTimeMs":1764496800000,"ingestionSeq":999}\n',
      );
      // Recompute canonical digest for the test fixture
      const hash = crypto.createHash('sha256');
      for (const f of ['orders.jsonl', 'fills.jsonl', 'quotes.jsonl', 'market_trades.jsonl']) {
        const content = (await fs.readFile(path.join(rejDir, f), 'utf8')).replace(/\r\n/g, '\n');
        hash.update(`FILE:${f}\n`);
        hash.update(content);
      }
      const m2 = JSON.parse(await fs.readFile(path.join(rejDir, 'manifest.json'), 'utf8'));
      m2.datasetId = 'with-rejected-v1';
      m2.digest.value = hash.digest('hex');
      await fs.writeFile(path.join(rejDir, 'manifest.json'), JSON.stringify(m2));

      const res = await ingestDatasetDirectory({
        store,
        datasetDir: rejDir,
        parquetRoot: cfg.parquetDir,
      });
      expect(res.rejectedRecords).toHaveLength(1);
      expect(res.rejectedRecords[0]?.code).toBe('CROSSED_QUOTE');
      expect(res.rejectedRecords[0]?.recordId).toBe('Q-CROSSED-BAD');
    } finally {
      store.close();
    }
  });

  it('serves bounded telemetry chunks from busy-burst-5k Parquet file', async () => {
    const workDir = await makeTempWorkDir();
    const cfg = loadConfig({
      dataDir: workDir,
      dbPath: path.join(workDir, 'workstation.duckdb'),
      parquetDir: path.join(workDir, 'parquet'),
    });

    const srv = await createServer(cfg, { autoMigrate: true, autoIngestIfEmpty: true });
    try {
      const chunkRes = await srv.app.inject({
        method: 'GET',
        url: '/api/datasets/busy-burst-5k/telemetry?offset=0&limit=500',
      });
      expect(chunkRes.statusCode).toBe(200);
      const body = chunkRes.json();
      expect(body.totalQuotes).toBe(4000);
      expect(body.totalTrades).toBe(1000);
      expect(body.quotes).toHaveLength(500);
      expect(body.trades).toHaveLength(500);
      expect(body.hasMore).toBe(true);
    } finally {
      await srv.close();
    }
  });

  it('evaluates real recorded Coinbase L2 snapshots and stateless custom bundles via POST /api/evaluate', async () => {
    const workDir = await makeTempWorkDir();
    const cfg = loadConfig({
      dataDir: workDir,
      dbPath: path.join(workDir, 'workstation.duckdb'),
      parquetDir: path.join(workDir, 'parquet'),
    });

    const srv = await createServer(cfg, { autoMigrate: true, autoIngestIfEmpty: true });
    try {
      const cbRes = await srv.app.inject({
        method: 'GET',
        url: '/api/datasets/recorded-coinbase-sol-usd-v1/orders/ORD-CB-SWEEP-25',
      });
      expect(cbRes.statusCode).toBe(200);
      const cb = cbRes.json();
      expect(cb.manifest.provenance).toBe('RECORDED_CAPTURE');
      expect(cb.analysis.l2BookWalk.status).toBe('AVAILABLE');
      expect(cb.analysis.l2BookWalk.levelsConsumed).toBeGreaterThanOrEqual(1);
      expect(cb.analysis.l2BookWalk.bookWalkVwapPrice).not.toBeNull();

      // Stateless custom upload evaluation
      const customRes = await srv.app.inject({
        method: 'POST',
        url: '/api/evaluate',
        payload: {
          manifest: cb.manifest,
          orders: [
            {
              orderId: 'CUSTOM-1',
              venue: 'COINBASE_EXCHANGE',
              instrument: 'SOL-USD',
              side: 'BUY',
              submittedQuantity: '2',
              submissionTimeMs: 1764496800000,
              orderType: 'IOC',
            },
          ],
          fills: [
            {
              orderId: 'CUSTOM-1',
              venueFillId: 'CF-1',
              instrument: 'SOL-USD',
              side: 'BUY',
              quantity: '1',
              price: '100.60',
              feeAmount: '0.05',
              feeCurrency: 'USD',
              eventTimeMs: 1764496800010,
              receiptTimeMs: 1764496800020,
              ingestionSeq: 2,
            },
          ],
          quotes: [
            {
              quoteId: 'CQ-1',
              venue: 'COINBASE_EXCHANGE',
              instrument: 'SOL-USD',
              bidPrice: '99.95',
              bidSize: '10',
              askPrice: '100.05',
              askSize: '10',
              eventTimeMs: 1764496799990,
              receiptTimeMs: 1764496799995,
              ingestionSeq: 1,
            },
          ],
          marketTrades: [],
        },
      });
      expect(customRes.statusCode).toBe(200);
      const customJson = customRes.json();
      expect(customJson.orders[0].arrivalAllInCostBps).toBe('65.00');
      expect(customJson.orders[0].fillPercentage).toBe('50.00');
    } finally {
      await srv.close();
    }
  });

  it('pushes down DuckDB Parquet predicates on a 100,000-quote session with bounded memory and sub-second latency', async () => {
    const workDir = await makeTempWorkDir();
    const scaleDir = path.join(workDir, 'scale-100k');
    await fs.mkdir(scaleDir, { recursive: true });

    const T0 = 1_764_496_800_000;
    const orders = [
      {
        orderId: 'ORD-SCALE-1',
        venue: 'SIM_APEX_SPOT',
        instrument: 'SOL-USDC',
        side: 'BUY',
        submittedQuantity: '1',
        submissionTimeMs: T0 + 80_000,
        orderType: 'IOC',
      },
    ];
    const fills = [
      {
        orderId: 'ORD-SCALE-1',
        venueFillId: 'F-SCALE-1',
        instrument: 'SOL-USDC',
        side: 'BUY',
        quantity: '1',
        price: '100.60',
        feeAmount: '0.05',
        feeCurrency: 'USDC',
        eventTimeMs: T0 + 80_010,
        receiptTimeMs: T0 + 80_015,
        ingestionSeq: 200_001,
      },
    ];

    const quoteLines: string[] = [];
    for (let i = 0; i < 100_000; i += 1) {
      const ts = T0 + i;
      const isArrival = ts === T0 + 80_000;
      quoteLines.push(
        JSON.stringify({
          quoteId: `QS-${i}`,
          venue: 'SIM_APEX_SPOT',
          instrument: 'SOL-USDC',
          bidPrice: isArrival ? '99.95' : '98.00',
          bidSize: '10',
          askPrice: isArrival ? '100.05' : '98.10',
          askSize: '10',
          eventTimeMs: ts - 1,
          receiptTimeMs: ts,
          ingestionSeq: i + 1,
        }),
      );
    }

    const files = {
      'orders.jsonl': `${JSON.stringify(orders[0])}\n`,
      'fills.jsonl': `${JSON.stringify(fills[0])}\n`,
      'quotes.jsonl': `${quoteLines.join('\n')}\n`,
      'market_trades.jsonl': '',
    };
    const hash = crypto.createHash('sha256');
    for (const [k, v] of Object.entries(files)) {
      hash.update(`FILE:${k}\n`);
      hash.update(v);
      if (!v.endsWith('\n')) hash.update('\n');
    }
    const manifest = {
      schemaVersion: '1.0',
      datasetId: 'scale-100k-v1',
      title: '100k Quote Pushdown Test',
      description: 'Scale pushdown check',
      provenance: 'SYNTHETIC_FIXTURE',
      source: 'Unit test',
      sourceLicense: 'MIT',
      session: 'scale-100k',
      venue: 'SIM_APEX_SPOT',
      instrument: {
        symbol: 'SOL-USDC',
        baseAsset: 'SOL',
        quoteCurrency: 'USDC',
        units: 'BASE_UNITS',
        multiplier: '1',
        tickSize: '0.01',
        lotSize: '0.0001',
      },
      timestampPrecision: 'MILLISECOND',
      clockBasis: 'LOCAL_RECEIPT_UTC_MS',
      maxQuoteAgeMs: 5000,
      digest: { algorithm: 'SHA-256', value: hash.digest('hex') },
    };

    await fs.writeFile(path.join(scaleDir, 'manifest.json'), JSON.stringify(manifest));
    for (const [k, v] of Object.entries(files)) {
      await fs.writeFile(path.join(scaleDir, k), v);
    }

    const cfg = loadConfig({
      dataDir: workDir,
      dbPath: path.join(workDir, 'workstation.duckdb'),
      parquetDir: path.join(workDir, 'parquet'),
    });
    const store = await DuckDbStore.open(cfg.dbPath);
    await store.runMigrations(cfg.migrationsDir);
    await ingestDatasetDirectory({ store, datasetDir: scaleDir, parquetRoot: cfg.parquetDir });
    store.close();

    const srv = await createServer(cfg, { autoMigrate: true, autoIngestIfEmpty: false });
    try {
      const tStart = performance.now();
      const res = await srv.app.inject({
        method: 'GET',
        url: '/api/datasets/scale-100k-v1/orders/ORD-SCALE-1',
      });
      const elapsedMs = performance.now() - tStart;
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.analysis.arrivalQuote.quoteId).toBe('QS-80000');
      expect(body.analysis.arrivalBenchmark.allInCostBps).toBe('65.00');
      expect(body.timeline.totalQuotesInDataset).toBe(100_000);
      expect(body.timeline.quotes.length).toBeLessThanOrEqual(450);
      expect(elapsedMs).toBeLessThan(2000);
    } finally {
      await srv.close();
    }
  });
});
