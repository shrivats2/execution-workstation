import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DatasetValidationError,
  validateDatasetAtBoundary,
  type DatasetManifest,
  type L2OrderBookSnapshot,
  type MarketQuote,
  type MarketTrade,
  type OrderFill,
  type ParentOrder,
  type RejectedRecord,
} from '@ew/domain';
import { computeDatasetDigest, fileExists, parseJsonlFile } from './digest.js';
import { type DuckDbStore, sqlPathLiteral } from './duckdb.js';
import { ExecutionRepository } from './repository.js';

export class IngestionError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'IngestionError';
    this.code = code;
  }
}

export interface IngestDatasetResult {
  readonly runId: string;
  readonly datasetId: string;
  readonly digest: string;
  readonly acceptedCounts: {
    readonly orders: number;
    readonly fills: number;
    readonly quotes: number;
    readonly marketTrades: number;
    readonly l2Snapshots: number;
  };
  readonly rejectedRecords: readonly RejectedRecord[];
  readonly parquetFiles: {
    readonly orders: string;
    readonly fills: string;
    readonly quotes: string;
    readonly marketTrades: string;
    readonly l2Snapshots: string;
  };
}

export async function ingestDatasetDirectory(params: {
  store: DuckDbStore;
  datasetDir: string;
  parquetRoot: string;
}): Promise<IngestDatasetResult> {
  const { store, datasetDir, parquetRoot } = params;
  const runId = `run-${crypto.randomUUID()}`;

  const manifestRaw = JSON.parse(
    await fs.readFile(path.join(datasetDir, 'manifest.json'), 'utf8'),
  ) as unknown;

  const l2Path = path.join(datasetDir, 'l2_snapshots.jsonl');
  const [rawOrders, rawFills, rawQuotes, rawTrades, rawL2] = await Promise.all([
    parseJsonlFile(path.join(datasetDir, 'orders.jsonl')),
    parseJsonlFile(path.join(datasetDir, 'fills.jsonl')),
    parseJsonlFile(path.join(datasetDir, 'quotes.jsonl')),
    parseJsonlFile(path.join(datasetDir, 'market_trades.jsonl')),
    (await fileExists(l2Path)) ? parseJsonlFile(l2Path) : Promise.resolve([]),
  ]);

  let validated;
  try {
    validated = validateDatasetAtBoundary({
      manifest: manifestRaw,
      orders: rawOrders,
      fills: rawFills,
      quotes: rawQuotes,
      marketTrades: rawTrades,
      l2Snapshots: rawL2,
    });
  } catch (err) {
    if (err instanceof DatasetValidationError) {
      throw new IngestionError(err.code, err.message);
    }
    throw err;
  }

  const { manifest, orders, fills, quotes, marketTrades, l2Snapshots, rejectedRecords } =
    validated;

  // Verify SHA-256 fixture digest strictly
  const actualDigest = await computeDatasetDigest(datasetDir);
  if (actualDigest !== manifest.digest.value) {
    throw new IngestionError(
      'DIGEST_MISMATCH',
      `Fixture "${manifest.datasetId}" digest mismatch: expected ${manifest.digest.value}, got ${actualDigest}`,
    );
  }

  const datasetParquetDir = path.join(parquetRoot, manifest.datasetId);
  await fs.mkdir(datasetParquetDir, { recursive: true });

  const parquetFiles = {
    orders: path.join(datasetParquetDir, 'orders.parquet'),
    fills: path.join(datasetParquetDir, 'fills.parquet'),
    quotes: path.join(datasetParquetDir, 'quotes.parquet'),
    marketTrades: path.join(datasetParquetDir, 'market_trades.parquet'),
    l2Snapshots: path.join(datasetParquetDir, 'l2_snapshots.parquet'),
  };

  await writeTablesToParquet({
    store,
    manifest,
    orders,
    fills,
    quotes,
    marketTrades,
    l2Snapshots,
    parquetFiles,
  });

  await store.withConnection(async (conn) => {
    await conn.run('BEGIN TRANSACTION');
    try {
      await conn.run(
        `INSERT OR REPLACE INTO datasets_manifest (
          dataset_id, schema_version, title, description, provenance, source, source_license,
          session, venue, instrument_json, timestamp_precision, clock_basis, max_quote_age_ms,
          digest_algorithm, digest_value, manifest_json, ingested_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, CURRENT_TIMESTAMP)`,
        [
          manifest.datasetId,
          manifest.schemaVersion,
          manifest.title,
          manifest.description,
          manifest.provenance,
          manifest.source,
          manifest.sourceLicense,
          manifest.session,
          manifest.venue,
          JSON.stringify(manifest.instrument),
          manifest.timestampPrecision,
          manifest.clockBasis,
          BigInt(manifest.maxQuoteAgeMs),
          manifest.digest.algorithm,
          manifest.digest.value,
          JSON.stringify(manifest),
        ],
      );

      await conn.run(
        `INSERT OR REPLACE INTO dataset_parquet_registry (
          dataset_id, orders_parquet, fills_parquet, quotes_parquet, market_trades_parquet,
          l2_snapshots_parquet, order_count, fill_count, quote_count, market_trade_count,
          l2_snapshot_count, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, CURRENT_TIMESTAMP)`,
        [
          manifest.datasetId,
          parquetFiles.orders,
          parquetFiles.fills,
          parquetFiles.quotes,
          parquetFiles.marketTrades,
          parquetFiles.l2Snapshots,
          BigInt(orders.length),
          BigInt(fills.length),
          BigInt(quotes.length),
          BigInt(marketTrades.length),
          BigInt(l2Snapshots.length),
        ],
      );

      await conn.run(
        `INSERT INTO ingestion_runs (
          run_id, dataset_id, digest_value, status,
          accepted_orders, accepted_fills, accepted_quotes, accepted_market_trades,
          rejected_count, started_at, finished_at
        ) VALUES ($1, $2, $3, 'SUCCESS', $4, $5, $6, $7, $8, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [
          runId,
          manifest.datasetId,
          actualDigest,
          BigInt(orders.length),
          BigInt(fills.length),
          BigInt(quotes.length),
          BigInt(marketTrades.length),
          BigInt(rejectedRecords.length),
        ],
      );

      for (const rec of rejectedRecords) {
        await conn.run(
          `INSERT INTO rejected_records (
            run_id, dataset_id, record_type, record_id, row_index, code, reason
          ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            runId,
            manifest.datasetId,
            rec.recordType,
            rec.recordId,
            BigInt(rec.index),
            rec.code,
            rec.reason,
          ],
        );
      }

      await conn.run('COMMIT');
    } catch (err) {
      await conn.run('ROLLBACK');
      throw err;
    }
  });

  // Compute data quality snapshots using bounded DuckDB Parquet pushdown queries
  const repo = new ExecutionRepository(store);
  const { qualityStats } = await repo.listOrdersWithQuality(manifest.datasetId);

  await store.withConnection(async (conn) => {
    await conn.run(
      `INSERT OR REPLACE INTO data_quality_snapshots (
        dataset_id, duplicate_fills_ignored, conflicting_fill_ids,
        late_excluded_quotes, missing_reason_orders, computed_at
      ) VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)`,
      [
        manifest.datasetId,
        BigInt(qualityStats.duplicateFillsIgnored),
        BigInt(qualityStats.conflictingFillIds),
        BigInt(qualityStats.lateExcludedQuotes),
        BigInt(qualityStats.missingReasonOrders),
      ],
    );
  });

  return {
    runId,
    datasetId: manifest.datasetId,
    digest: actualDigest,
    acceptedCounts: {
      orders: orders.length,
      fills: fills.length,
      quotes: quotes.length,
      marketTrades: marketTrades.length,
      l2Snapshots: l2Snapshots.length,
    },
    rejectedRecords,
    parquetFiles,
  };
}

async function writeTablesToParquet(params: {
  store: DuckDbStore;
  manifest: DatasetManifest;
  orders: readonly ParentOrder[];
  fills: readonly OrderFill[];
  quotes: readonly MarketQuote[];
  marketTrades: readonly MarketTrade[];
  l2Snapshots: readonly L2OrderBookSnapshot[];
  parquetFiles: {
    readonly orders: string;
    readonly fills: string;
    readonly quotes: string;
    readonly marketTrades: string;
    readonly l2Snapshots: string;
  };
}): Promise<void> {
  const { store, orders, fills, quotes, marketTrades, l2Snapshots, parquetFiles } = params;

  await store.withConnection(async (conn) => {
    await conn.run(`
      CREATE OR REPLACE TEMP TABLE tmp_orders (
        order_id VARCHAR,
        venue VARCHAR,
        instrument VARCHAR,
        side VARCHAR,
        submitted_quantity VARCHAR,
        submission_time_ms BIGINT,
        order_type VARCHAR,
        note VARCHAR
      );
      CREATE OR REPLACE TEMP TABLE tmp_fills (
        order_id VARCHAR,
        venue_fill_id VARCHAR,
        instrument VARCHAR,
        side VARCHAR,
        quantity VARCHAR,
        price VARCHAR,
        fee_amount VARCHAR,
        fee_currency VARCHAR,
        event_time_ms BIGINT,
        receipt_time_ms BIGINT,
        ingestion_seq BIGINT,
        liquidity_role VARCHAR
      );
      CREATE OR REPLACE TEMP TABLE tmp_quotes (
        quote_id VARCHAR,
        venue VARCHAR,
        instrument VARCHAR,
        bid_price VARCHAR,
        bid_size VARCHAR,
        ask_price VARCHAR,
        ask_size VARCHAR,
        event_time_ms BIGINT,
        receipt_time_ms BIGINT,
        ingestion_seq BIGINT
      );
      CREATE OR REPLACE TEMP TABLE tmp_market_trades (
        trade_id VARCHAR,
        venue VARCHAR,
        instrument VARCHAR,
        price VARCHAR,
        quantity VARCHAR,
        aggressor_side VARCHAR,
        event_time_ms BIGINT,
        receipt_time_ms BIGINT,
        ingestion_seq BIGINT
      );
      CREATE OR REPLACE TEMP TABLE tmp_l2_snapshots (
        snapshot_id VARCHAR,
        venue VARCHAR,
        instrument VARCHAR,
        event_time_ms BIGINT,
        receipt_time_ms BIGINT,
        ingestion_seq BIGINT,
        bids_json VARCHAR,
        asks_json VARCHAR
      );
    `);

    const ordApp = await conn.createAppender('tmp_orders');
    try {
      for (const o of orders) {
        ordApp.appendVarchar(o.orderId);
        ordApp.appendVarchar(o.venue);
        ordApp.appendVarchar(o.instrument);
        ordApp.appendVarchar(o.side);
        ordApp.appendVarchar(o.submittedQuantity);
        ordApp.appendBigInt(BigInt(o.submissionTimeMs));
        ordApp.appendVarchar(o.orderType);
        if (o.note !== undefined) ordApp.appendVarchar(o.note);
        else ordApp.appendNull();
        ordApp.endRow();
      }
      ordApp.flushSync();
    } finally {
      ordApp.closeSync();
    }

    const fillApp = await conn.createAppender('tmp_fills');
    try {
      for (const f of fills) {
        fillApp.appendVarchar(f.orderId);
        fillApp.appendVarchar(f.venueFillId);
        fillApp.appendVarchar(f.instrument);
        fillApp.appendVarchar(f.side);
        fillApp.appendVarchar(f.quantity);
        fillApp.appendVarchar(f.price);
        fillApp.appendVarchar(f.feeAmount);
        fillApp.appendVarchar(f.feeCurrency);
        fillApp.appendBigInt(BigInt(f.eventTimeMs));
        fillApp.appendBigInt(BigInt(f.receiptTimeMs));
        fillApp.appendBigInt(BigInt(f.ingestionSeq));
        fillApp.appendVarchar(f.liquidityRole ?? 'UNKNOWN');
        fillApp.endRow();
      }
      fillApp.flushSync();
    } finally {
      fillApp.closeSync();
    }

    const quoteApp = await conn.createAppender('tmp_quotes');
    try {
      for (const q of quotes) {
        quoteApp.appendVarchar(q.quoteId);
        quoteApp.appendVarchar(q.venue);
        quoteApp.appendVarchar(q.instrument);
        quoteApp.appendVarchar(q.bidPrice);
        quoteApp.appendVarchar(q.bidSize);
        quoteApp.appendVarchar(q.askPrice);
        quoteApp.appendVarchar(q.askSize);
        quoteApp.appendBigInt(BigInt(q.eventTimeMs));
        quoteApp.appendBigInt(BigInt(q.receiptTimeMs));
        quoteApp.appendBigInt(BigInt(q.ingestionSeq));
        quoteApp.endRow();
      }
      quoteApp.flushSync();
    } finally {
      quoteApp.closeSync();
    }

    const tradeApp = await conn.createAppender('tmp_market_trades');
    try {
      for (const t of marketTrades) {
        tradeApp.appendVarchar(t.tradeId);
        tradeApp.appendVarchar(t.venue);
        tradeApp.appendVarchar(t.instrument);
        tradeApp.appendVarchar(t.price);
        tradeApp.appendVarchar(t.quantity);
        tradeApp.appendVarchar(t.aggressorSide);
        tradeApp.appendBigInt(BigInt(t.eventTimeMs));
        tradeApp.appendBigInt(BigInt(t.receiptTimeMs));
        tradeApp.appendBigInt(BigInt(t.ingestionSeq));
        tradeApp.endRow();
      }
      tradeApp.flushSync();
    } finally {
      tradeApp.closeSync();
    }

    const l2App = await conn.createAppender('tmp_l2_snapshots');
    try {
      for (const s of l2Snapshots) {
        l2App.appendVarchar(s.snapshotId);
        l2App.appendVarchar(s.venue);
        l2App.appendVarchar(s.instrument);
        l2App.appendBigInt(BigInt(s.eventTimeMs));
        l2App.appendBigInt(BigInt(s.receiptTimeMs));
        l2App.appendBigInt(BigInt(s.ingestionSeq));
        l2App.appendVarchar(JSON.stringify(s.bids));
        l2App.appendVarchar(JSON.stringify(s.asks));
        l2App.endRow();
      }
      l2App.flushSync();
    } finally {
      l2App.closeSync();
    }

    await conn.run(`
      COPY (SELECT * FROM tmp_orders ORDER BY submission_time_ms ASC, order_id ASC)
      TO ${sqlPathLiteral(parquetFiles.orders)} (FORMAT PARQUET, COMPRESSION ZSTD);

      COPY (SELECT * FROM tmp_fills ORDER BY receipt_time_ms ASC, ingestion_seq ASC, venue_fill_id ASC)
      TO ${sqlPathLiteral(parquetFiles.fills)} (FORMAT PARQUET, COMPRESSION ZSTD);

      COPY (SELECT * FROM tmp_quotes ORDER BY receipt_time_ms ASC, ingestion_seq ASC, quote_id ASC)
      TO ${sqlPathLiteral(parquetFiles.quotes)} (FORMAT PARQUET, COMPRESSION ZSTD);

      COPY (SELECT * FROM tmp_market_trades ORDER BY receipt_time_ms ASC, ingestion_seq ASC, trade_id ASC)
      TO ${sqlPathLiteral(parquetFiles.marketTrades)} (FORMAT PARQUET, COMPRESSION ZSTD);

      COPY (SELECT * FROM tmp_l2_snapshots ORDER BY receipt_time_ms ASC, ingestion_seq ASC, snapshot_id ASC)
      TO ${sqlPathLiteral(parquetFiles.l2Snapshots)} (FORMAT PARQUET, COMPRESSION ZSTD);
    `);
  });
}

export async function ingestAllFixtures(params: {
  store: DuckDbStore;
  fixturesDir: string;
  parquetRoot: string;
  datasetFilter?: string;
}): Promise<IngestDatasetResult[]> {
  const { store, fixturesDir, parquetRoot, datasetFilter } = params;
  const entries = await fs.readdir(fixturesDir, { withFileTypes: true });
  const dirs = entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .filter((name) => (datasetFilter ? name === datasetFilter : true))
    .sort((a, b) => a.localeCompare(b));

  if (datasetFilter && dirs.length === 0) {
    throw new IngestionError(
      'FIXTURE_NOT_FOUND',
      `Fixture directory "${datasetFilter}" not found under ${fixturesDir}`,
    );
  }

  const results: IngestDatasetResult[] = [];
  for (const dir of dirs) {
    const res = await ingestDatasetDirectory({
      store,
      datasetDir: path.join(fixturesDir, dir),
      parquetRoot,
    });
    results.push(res);
  }
  return results;
}
