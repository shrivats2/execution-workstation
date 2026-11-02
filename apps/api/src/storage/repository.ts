import type { DuckDBConnection } from '@duckdb/node-api';
import {
  ExactRational,
  evaluateOrderExecution,
  type DatasetManifest,
  type L2OrderBookSnapshot,
  type L2PriceLevel,
  type LiquidityRole,
  type MarketQuote,
  type MarketTrade,
  type OrderExecutionAnalysis,
  type OrderFill,
  type ParentOrder,
  type RejectedRecord,
} from '@ew/domain';
import { type DuckDbStore, sqlPathLiteral } from './duckdb.js';

export class RepositoryError extends Error {
  readonly code: string;
  readonly statusCode: number;
  constructor(code: string, message: string, statusCode = 404) {
    super(message);
    this.name = 'RepositoryError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface DatasetSummary {
  readonly manifest: DatasetManifest;
  readonly counts: {
    readonly orders: number;
    readonly fills: number;
    readonly quotes: number;
    readonly marketTrades: number;
    readonly l2Snapshots: number;
  };
  readonly dataQuality: {
    readonly duplicateFillsIgnored: number;
    readonly conflictingFillIds: number;
    readonly lateExcludedQuotes: number;
    readonly missingReasonOrders: number;
    readonly rejectedAtIngest: number;
  };
  readonly parquetFiles: {
    readonly orders: string;
    readonly fills: string;
    readonly quotes: string;
    readonly marketTrades: string;
    readonly l2Snapshots: string | null;
  };
  readonly lastRunId: string | null;
}

export interface OrderSummaryItem {
  readonly orderId: string;
  readonly venue: string;
  readonly instrument: string;
  readonly side: 'BUY' | 'SELL';
  readonly orderType: 'LIMIT' | 'MARKET' | 'IOC' | 'TWAP_SLICE';
  readonly submittedQuantity: string;
  readonly filledQuantity: string;
  readonly residualQuantity: string;
  readonly fillPercentage: string;
  readonly executionStatus: OrderExecutionAnalysis['executionStatus'];
  readonly submissionTimeMs: number;
  readonly fillAveragePrice: string | null;
  readonly arrivalMidpoint: string | null;
  readonly arrivalQuoteAgeMs: number | null;
  readonly arrivalPriceCostBps: string | null;
  readonly arrivalFeeCostBps: string | null;
  readonly arrivalAllInCostBps: string | null;
  readonly intervalVwapPrice: string | null;
  readonly intervalVwapAllInCostBps: string | null;
  readonly missingReasonCodes: readonly string[];
  readonly note?: string;
}

export interface TimelineQuotePoint {
  readonly quoteId: string;
  readonly bidPrice: string;
  readonly askPrice: string;
  readonly midpoint: string;
  readonly bidSize: string;
  readonly askSize: string;
  readonly eventTimeMs: number;
  readonly receiptTimeMs: number;
  readonly ingestionSeq: number;
  readonly phase: 'PRE_SUBMIT' | 'EXECUTION' | 'POST_TRADE' | 'EXCLUDED_LATE';
}

export interface TimelineTradePoint {
  readonly tradeId: string;
  readonly price: string;
  readonly quantity: string;
  readonly aggressorSide: 'BUY' | 'SELL' | 'UNKNOWN';
  readonly eventTimeMs: number;
  readonly receiptTimeMs: number;
  readonly ingestionSeq: number;
  readonly phase: 'PRE_SUBMIT' | 'EXECUTION' | 'POST_TRADE';
}

export interface OrderDrilldownResponse {
  readonly manifest: DatasetManifest;
  readonly analysis: OrderExecutionAnalysis;
  readonly timeline: {
    readonly submissionTimeMs: number;
    readonly lastFillTimeMs: number | null;
    readonly quotes: readonly TimelineQuotePoint[];
    readonly trades: readonly TimelineTradePoint[];
    readonly totalQuotesInDataset: number;
    readonly totalTradesInDataset: number;
  };
  readonly rejectedAtIngest: readonly RejectedRecord[];
}

export interface TelemetryChunkResponse {
  readonly datasetId: string;
  readonly totalQuotes: number;
  readonly totalTrades: number;
  readonly offset: number;
  readonly limit: number;
  readonly quotes: readonly MarketQuote[];
  readonly trades: readonly MarketTrade[];
  readonly hasMore: boolean;
}

interface RegistryPaths {
  readonly manifest: DatasetManifest;
  readonly ordersParquet: string;
  readonly fillsParquet: string;
  readonly quotesParquet: string;
  readonly marketTradesParquet: string;
  readonly l2SnapshotsParquet: string | null;
  readonly counts: DatasetSummary['counts'];
}

function mapOrderRow(r: Record<string, unknown>): ParentOrder {
  const base: ParentOrder = {
    orderId: String(r.order_id),
    venue: String(r.venue),
    instrument: String(r.instrument),
    side: String(r.side) as 'BUY' | 'SELL',
    submittedQuantity: String(r.submitted_quantity),
    submissionTimeMs: Number(r.submission_time_ms),
    orderType: String(r.order_type) as ParentOrder['orderType'],
  };
  if (r.note !== null && r.note !== undefined) {
    return { ...base, note: String(r.note) };
  }
  return base;
}

function mapFillRow(r: Record<string, unknown>): OrderFill {
  return {
    orderId: String(r.order_id),
    venueFillId: String(r.venue_fill_id),
    instrument: String(r.instrument),
    side: String(r.side) as 'BUY' | 'SELL',
    quantity: String(r.quantity),
    price: String(r.price),
    feeAmount: String(r.fee_amount),
    feeCurrency: String(r.fee_currency),
    eventTimeMs: Number(r.event_time_ms),
    receiptTimeMs: Number(r.receipt_time_ms),
    ingestionSeq: Number(r.ingestion_seq),
    liquidityRole: String(r.liquidity_role ?? 'UNKNOWN') as LiquidityRole,
  };
}

function mapQuoteRow(r: Record<string, unknown>): MarketQuote {
  return {
    quoteId: String(r.quote_id),
    venue: String(r.venue),
    instrument: String(r.instrument),
    bidPrice: String(r.bid_price),
    bidSize: String(r.bid_size),
    askPrice: String(r.ask_price),
    askSize: String(r.ask_size),
    eventTimeMs: Number(r.event_time_ms),
    receiptTimeMs: Number(r.receipt_time_ms),
    ingestionSeq: Number(r.ingestion_seq),
  };
}

function mapTradeRow(r: Record<string, unknown>): MarketTrade {
  return {
    tradeId: String(r.trade_id),
    venue: String(r.venue),
    instrument: String(r.instrument),
    price: String(r.price),
    quantity: String(r.quantity),
    aggressorSide: String(r.aggressor_side) as MarketTrade['aggressorSide'],
    eventTimeMs: Number(r.event_time_ms),
    receiptTimeMs: Number(r.receipt_time_ms),
    ingestionSeq: Number(r.ingestion_seq),
  };
}

function mapL2Row(r: Record<string, unknown>): L2OrderBookSnapshot {
  return {
    snapshotId: String(r.snapshot_id),
    venue: String(r.venue),
    instrument: String(r.instrument),
    eventTimeMs: Number(r.event_time_ms),
    receiptTimeMs: Number(r.receipt_time_ms),
    ingestionSeq: Number(r.ingestion_seq),
    bids: JSON.parse(String(r.bids_json)) as L2PriceLevel[],
    asks: JSON.parse(String(r.asks_json)) as L2PriceLevel[],
  };
}

function downsamplePreserveEndpoints<T>(items: readonly T[], maxPoints: number): readonly T[] {
  if (items.length <= maxPoints) return items;
  const out: T[] = [];
  const step = (items.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i += 1) {
    const idx = Math.min(items.length - 1, Math.round(i * step));
    const item = items[idx];
    if (item !== undefined) out.push(item);
  }
  return out;
}

export function buildTimelineForOrder(params: {
  order: ParentOrder;
  analysis: OrderExecutionAnalysis;
  quotes: readonly MarketQuote[];
  marketTrades: readonly MarketTrade[];
  totalQuotesInDataset: number;
  totalTradesInDataset: number;
}): OrderDrilldownResponse['timeline'] {
  const { order, analysis, quotes, marketTrades, totalQuotesInDataset, totalTradesInDataset } =
    params;
  const lateQuoteIds = new Set(analysis.excludedLateQuotes.map((q) => q.quote.quoteId));
  const endWindowMs = analysis.lastFillTimeMs ?? order.submissionTimeMs;
  const execSpanMs = Math.max(100, endWindowMs - order.submissionTimeMs);
  const windowStartMs = Math.min(
    order.submissionTimeMs - Math.max(200, Math.round(execSpanMs * 0.5)),
    analysis.arrivalQuote ? analysis.arrivalQuote.receiptTimeMs - 50 : order.submissionTimeMs - 200,
  );
  const windowEndMs = endWindowMs + Math.max(220, Math.round(execSpanMs * 0.5));

  const scopedQuotes = quotes.filter(
    (q) =>
      (q.receiptTimeMs >= windowStartMs && q.receiptTimeMs <= windowEndMs) ||
      lateQuoteIds.has(q.quoteId),
  );
  const scopedTrades = marketTrades.filter(
    (t) => t.receiptTimeMs >= windowStartMs && t.receiptTimeMs <= windowEndMs,
  );

  const two = ExactRational.fromInt(2);
  const timelineQuotesRaw: TimelineQuotePoint[] = scopedQuotes.map((q) => {
    const mid = ExactRational.parse(q.bidPrice)
      .add(ExactRational.parse(q.askPrice))
      .div(two)
      .formatFixed(4);
    let phase: TimelineQuotePoint['phase'];
    if (lateQuoteIds.has(q.quoteId)) {
      phase = 'EXCLUDED_LATE';
    } else if (q.receiptTimeMs <= order.submissionTimeMs) {
      phase = 'PRE_SUBMIT';
    } else if (q.receiptTimeMs <= endWindowMs) {
      phase = 'EXECUTION';
    } else {
      phase = 'POST_TRADE';
    }
    return {
      quoteId: q.quoteId,
      bidPrice: q.bidPrice,
      askPrice: q.askPrice,
      midpoint: mid,
      bidSize: q.bidSize,
      askSize: q.askSize,
      eventTimeMs: q.eventTimeMs,
      receiptTimeMs: q.receiptTimeMs,
      ingestionSeq: q.ingestionSeq,
      phase,
    };
  });

  const timelineTradesRaw: TimelineTradePoint[] = scopedTrades.map((t) => {
    let phase: TimelineTradePoint['phase'];
    if (t.receiptTimeMs < order.submissionTimeMs) {
      phase = 'PRE_SUBMIT';
    } else if (t.receiptTimeMs <= endWindowMs) {
      phase = 'EXECUTION';
    } else {
      phase = 'POST_TRADE';
    }
    return {
      tradeId: t.tradeId,
      price: t.price,
      quantity: t.quantity,
      aggressorSide: t.aggressorSide,
      eventTimeMs: t.eventTimeMs,
      receiptTimeMs: t.receiptTimeMs,
      ingestionSeq: t.ingestionSeq,
      phase,
    };
  });

  return {
    submissionTimeMs: order.submissionTimeMs,
    lastFillTimeMs: analysis.lastFillTimeMs,
    quotes: downsamplePreserveEndpoints(timelineQuotesRaw, 450),
    trades: downsamplePreserveEndpoints(timelineTradesRaw, 350),
    totalQuotesInDataset,
    totalTradesInDataset,
  };
}

/**
 * Queries strictly the bounded slice of Parquet data needed to evaluate one parent order
 * using DuckDB SQL pushdown (arrival/prevailing quotes, excluded late traps, closed-window
 * market prints, and latest L2 depth snapshot). Memory stays O(order fills + window) even on
 * multi-million-row Parquet sessions.
 */
async function queryOrderPushdownInputs(
  conn: DuckDBConnection,
  paths: RegistryPaths,
  order: ParentOrder,
  orderFills: readonly OrderFill[],
): Promise<{
  quotes: MarketQuote[];
  marketTrades: MarketTrade[];
  l2Snapshots: L2OrderBookSnapshot[];
}> {
  const cutoffs = Array.from(
    new Set([order.submissionTimeMs, ...orderFills.map((f) => f.receiptTimeMs)]),
  ).filter((n) => Number.isSafeInteger(n) && n >= 0);

  const valuesSql = cutoffs.map((c) => `(${c}::BIGINT)`).join(', ');
  const quotesLit = sqlPathLiteral(paths.quotesParquet);

  // 1. Push down causal quote lookup per cutoff timestamp (preserving equal-ts ties up to 10 deep)
  const causalQuotesReader = await conn.runAndReadAll(
    `WITH cutoffs(cutoff_ms) AS (VALUES ${valuesSql}),
     ranked AS (
       SELECT q.*,
              ROW_NUMBER() OVER (
                PARTITION BY c.cutoff_ms
                ORDER BY q.receipt_time_ms DESC, q.ingestion_seq DESC, q.quote_id DESC
              ) AS rn
       FROM cutoffs c
       JOIN read_parquet(${quotesLit}) q
         ON q.venue = $1
        AND q.instrument = $2
        AND q.receipt_time_ms <= c.cutoff_ms
     )
     SELECT DISTINCT quote_id, venue, instrument, bid_price, bid_size, ask_price, ask_size,
            event_time_ms, receipt_time_ms, ingestion_seq
     FROM ranked
     WHERE rn <= 10
     ORDER BY receipt_time_ms ASC, ingestion_seq ASC, quote_id ASC`,
    [order.venue, order.instrument],
  );

  // 2. Push down excluded late-arriving quotes (arrived after submit with earlier eventTime)
  const lateQuotesReader = await conn.runAndReadAll(
    `SELECT * FROM read_parquet(${quotesLit})
     WHERE venue = $1
       AND instrument = $2
       AND receipt_time_ms > $3
       AND event_time_ms <= $3
     ORDER BY receipt_time_ms ASC, ingestion_seq ASC, quote_id ASC
     LIMIT 200`,
    [order.venue, order.instrument, BigInt(order.submissionTimeMs)],
  );

  const quoteMap = new Map<string, MarketQuote>();
  for (const row of causalQuotesReader.getRowObjects()) {
    const q = mapQuoteRow(row);
    quoteMap.set(q.quoteId, q);
  }
  for (const row of lateQuotesReader.getRowObjects()) {
    const q = mapQuoteRow(row);
    quoteMap.set(q.quoteId, q);
  }

  // 3. Push down closed-interval market prints [submissionTimeMs, lastFillTimeMs]
  let marketTrades: MarketTrade[] = [];
  if (orderFills.length > 0) {
    let lastFillTimeMs = orderFills[0]!.receiptTimeMs;
    for (const f of orderFills) {
      if (f.receiptTimeMs > lastFillTimeMs) lastFillTimeMs = f.receiptTimeMs;
    }
    const tradesReader = await conn.runAndReadAll(
      `SELECT * FROM read_parquet(${sqlPathLiteral(paths.marketTradesParquet)})
       WHERE venue = $1
         AND instrument = $2
         AND receipt_time_ms >= $3
         AND receipt_time_ms <= $4
       ORDER BY receipt_time_ms ASC, ingestion_seq ASC, trade_id ASC`,
      [
        order.venue,
        order.instrument,
        BigInt(order.submissionTimeMs),
        BigInt(lastFillTimeMs),
      ],
    );
    marketTrades = tradesReader.getRowObjects().map(mapTradeRow);
  }

  // 4. Push down latest L2 depth snapshot observed on or before submissionTimeMs
  let l2Snapshots: L2OrderBookSnapshot[] = [];
  if (paths.l2SnapshotsParquet) {
    const l2Reader = await conn.runAndReadAll(
      `SELECT * FROM read_parquet(${sqlPathLiteral(paths.l2SnapshotsParquet)})
       WHERE venue = $1
         AND instrument = $2
         AND receipt_time_ms <= $3
       ORDER BY receipt_time_ms DESC, ingestion_seq DESC, snapshot_id DESC
       LIMIT 5`,
      [order.venue, order.instrument, BigInt(order.submissionTimeMs)],
    );
    l2Snapshots = l2Reader.getRowObjects().map(mapL2Row);
  }

  return {
    quotes: Array.from(quoteMap.values()),
    marketTrades,
    l2Snapshots,
  };
}

export class ExecutionRepository {
  constructor(private readonly store: DuckDbStore) {}

  async getHealth(): Promise<{
    status: 'ok';
    dbPath: string;
    migrationsApplied: readonly string[];
    datasetCount: number;
  }> {
    return this.store.withConnection(async (conn) => {
      const migReader = await conn.runAndReadAll(
        'SELECT version FROM schema_migrations ORDER BY version ASC',
      );
      const dsReader = await conn.runAndReadAll(
        'SELECT COUNT(*) AS cnt FROM datasets_manifest',
      );
      const cnt = Number(dsReader.getRowObjects()[0]?.cnt ?? 0);
      return {
        status: 'ok',
        dbPath: this.store.dbPath,
        migrationsApplied: migReader.getRowObjects().map((r) => String(r.version)),
        datasetCount: cnt,
      };
    });
  }

  async listDatasets(): Promise<DatasetSummary[]> {
    return this.store.withConnection(async (conn) => {
      const reader = await conn.runAndReadAll(`
        SELECT
          m.dataset_id,
          m.manifest_json,
          p.orders_parquet,
          p.fills_parquet,
          p.quotes_parquet,
          p.market_trades_parquet,
          p.l2_snapshots_parquet,
          p.order_count,
          p.fill_count,
          p.quote_count,
          p.market_trade_count,
          COALESCE(p.l2_snapshot_count, 0) AS l2_snapshot_count,
          COALESCE(q.duplicate_fills_ignored, 0) AS duplicate_fills_ignored,
          COALESCE(q.conflicting_fill_ids, 0) AS conflicting_fill_ids,
          COALESCE(q.late_excluded_quotes, 0) AS late_excluded_quotes,
          COALESCE(q.missing_reason_orders, 0) AS missing_reason_orders,
          (
            SELECT r.run_id FROM ingestion_runs r
            WHERE r.dataset_id = m.dataset_id
            ORDER BY r.started_at DESC
            LIMIT 1
          ) AS last_run_id,
          (
            SELECT COALESCE(r.rejected_count, 0) FROM ingestion_runs r
            WHERE r.dataset_id = m.dataset_id
            ORDER BY r.started_at DESC
            LIMIT 1
          ) AS rejected_at_ingest
        FROM datasets_manifest m
        JOIN dataset_parquet_registry p ON p.dataset_id = m.dataset_id
        LEFT JOIN data_quality_snapshots q ON q.dataset_id = m.dataset_id
        ORDER BY m.dataset_id ASC
      `);

      return reader.getRowObjects().map((row) => ({
        manifest: JSON.parse(String(row.manifest_json)) as DatasetManifest,
        counts: {
          orders: Number(row.order_count),
          fills: Number(row.fill_count),
          quotes: Number(row.quote_count),
          marketTrades: Number(row.market_trade_count),
          l2Snapshots: Number(row.l2_snapshot_count ?? 0),
        },
        dataQuality: {
          duplicateFillsIgnored: Number(row.duplicate_fills_ignored),
          conflictingFillIds: Number(row.conflicting_fill_ids),
          lateExcludedQuotes: Number(row.late_excluded_quotes),
          missingReasonOrders: Number(row.missing_reason_orders),
          rejectedAtIngest: Number(row.rejected_at_ingest ?? 0),
        },
        parquetFiles: {
          orders: String(row.orders_parquet),
          fills: String(row.fills_parquet),
          quotes: String(row.quotes_parquet),
          marketTrades: String(row.market_trades_parquet),
          l2Snapshots: row.l2_snapshots_parquet ? String(row.l2_snapshots_parquet) : null,
        },
        lastRunId: row.last_run_id !== null ? String(row.last_run_id) : null,
      }));
    });
  }

  private async getDatasetPaths(datasetId: string): Promise<RegistryPaths> {
    return this.store.withConnection(async (conn) => {
      const reader = await conn.runAndReadAll(
        `SELECT m.manifest_json, p.orders_parquet, p.fills_parquet, p.quotes_parquet,
                p.market_trades_parquet, p.l2_snapshots_parquet,
                p.order_count, p.fill_count, p.quote_count, p.market_trade_count,
                COALESCE(p.l2_snapshot_count, 0) AS l2_snapshot_count
         FROM datasets_manifest m
         JOIN dataset_parquet_registry p ON p.dataset_id = m.dataset_id
         WHERE m.dataset_id = $1`,
        [datasetId],
      );
      const row = reader.getRowObjects()[0];
      if (!row) {
        throw new RepositoryError(
          'DATASET_NOT_FOUND',
          `Dataset "${datasetId}" not found in workstation catalog.`,
          404,
        );
      }
      return {
        manifest: JSON.parse(String(row.manifest_json)) as DatasetManifest,
        ordersParquet: String(row.orders_parquet),
        fillsParquet: String(row.fills_parquet),
        quotesParquet: String(row.quotes_parquet),
        marketTradesParquet: String(row.market_trades_parquet),
        l2SnapshotsParquet: row.l2_snapshots_parquet ? String(row.l2_snapshots_parquet) : null,
        counts: {
          orders: Number(row.order_count),
          fills: Number(row.fill_count),
          quotes: Number(row.quote_count),
          marketTrades: Number(row.market_trade_count),
          l2Snapshots: Number(row.l2_snapshot_count ?? 0),
        },
      };
    });
  }

  async listOrdersWithQuality(datasetId: string): Promise<{
    manifest: DatasetManifest;
    orders: OrderSummaryItem[];
    qualityStats: {
      duplicateFillsIgnored: number;
      conflictingFillIds: number;
      lateExcludedQuotes: number;
      missingReasonOrders: number;
    };
  }> {
    const paths = await this.getDatasetPaths(datasetId);
    return this.store.withConnection(async (conn) => {
      const [ordR, fillR] = await Promise.all([
        conn.runAndReadAll(
          `SELECT * FROM read_parquet(${sqlPathLiteral(paths.ordersParquet)})
           ORDER BY submission_time_ms ASC, order_id ASC`,
        ),
        conn.runAndReadAll(
          `SELECT * FROM read_parquet(${sqlPathLiteral(paths.fillsParquet)})
           ORDER BY receipt_time_ms ASC, ingestion_seq ASC`,
        ),
      ]);

      const orders = ordR.getRowObjects().map(mapOrderRow);
      const allFills = fillR.getRowObjects().map(mapFillRow);
      const fillsByOrder = new Map<string, OrderFill[]>();
      for (const f of allFills) {
        const list = fillsByOrder.get(f.orderId) ?? [];
        list.push(f);
        fillsByOrder.set(f.orderId, list);
      }

      let duplicateFillsIgnored = 0;
      let conflictingFillIds = 0;
      let lateExcludedQuotes = 0;
      let missingReasonOrders = 0;
      const summaries: OrderSummaryItem[] = [];

      for (const order of orders) {
        const orderFills = fillsByOrder.get(order.orderId) ?? [];
        const scoped = await queryOrderPushdownInputs(conn, paths, order, orderFills);
        const analysis = evaluateOrderExecution({
          manifest: paths.manifest,
          order,
          fills: orderFills,
          quotes: scoped.quotes,
          marketTrades: scoped.marketTrades,
          l2Snapshots: scoped.l2Snapshots,
        });

        duplicateFillsIgnored += analysis.duplicateFillsIgnored;
        conflictingFillIds += analysis.conflictingFills.length;
        lateExcludedQuotes += analysis.excludedLateQuotes.length;
        if (analysis.missingReasons.length > 0) missingReasonOrders += 1;

        summaries.push({
          orderId: order.orderId,
          venue: order.venue,
          instrument: order.instrument,
          side: order.side,
          orderType: order.orderType,
          submittedQuantity: analysis.submittedQuantity,
          filledQuantity: analysis.filledQuantity,
          residualQuantity: analysis.residualQuantity,
          fillPercentage: analysis.fillPercentage,
          executionStatus: analysis.executionStatus,
          submissionTimeMs: order.submissionTimeMs,
          fillAveragePrice: analysis.fillAveragePrice,
          arrivalMidpoint: analysis.arrivalBenchmark.benchmarkPrice,
          arrivalQuoteAgeMs: analysis.arrivalQuote?.quoteAgeMs ?? null,
          arrivalPriceCostBps: analysis.arrivalBenchmark.priceCostBps,
          arrivalFeeCostBps: analysis.arrivalBenchmark.feeCostBps,
          arrivalAllInCostBps: analysis.arrivalBenchmark.allInCostBps,
          intervalVwapPrice: analysis.intervalVwapBenchmark.benchmarkPrice,
          intervalVwapAllInCostBps: analysis.intervalVwapBenchmark.allInCostBps,
          missingReasonCodes: analysis.missingReasons.map((r) => r.code),
          ...(order.note ? { note: order.note } : {}),
        });
      }

      return {
        manifest: paths.manifest,
        orders: summaries,
        qualityStats: {
          duplicateFillsIgnored,
          conflictingFillIds,
          lateExcludedQuotes,
          missingReasonOrders,
        },
      };
    });
  }

  async listOrders(datasetId: string): Promise<{
    manifest: DatasetManifest;
    orders: OrderSummaryItem[];
  }> {
    const { manifest, orders } = await this.listOrdersWithQuality(datasetId);
    return { manifest, orders };
  }

  async getOrderDrilldown(datasetId: string, orderId: string): Promise<OrderDrilldownResponse> {
    const paths = await this.getDatasetPaths(datasetId);
    return this.store.withConnection(async (conn) => {
      const ordReader = await conn.runAndReadAll(
        `SELECT * FROM read_parquet(${sqlPathLiteral(paths.ordersParquet)}) WHERE order_id = $1`,
        [orderId],
      );
      const ordRow = ordReader.getRowObjects()[0];
      if (!ordRow) {
        throw new RepositoryError(
          'ORDER_NOT_FOUND',
          `Order "${orderId}" not found in dataset "${datasetId}".`,
          404,
        );
      }
      const order = mapOrderRow(ordRow);

      const [fillR, rejR] = await Promise.all([
        conn.runAndReadAll(
          `SELECT * FROM read_parquet(${sqlPathLiteral(paths.fillsParquet)}) WHERE order_id = $1`,
          [orderId],
        ),
        conn.runAndReadAll(
          `SELECT record_type, record_id, row_index, code, reason
           FROM rejected_records
           WHERE dataset_id = $1
           ORDER BY row_index ASC
           LIMIT 100`,
          [datasetId],
        ),
      ]);

      const orderFills = fillR.getRowObjects().map(mapFillRow);
      const rejectedAtIngest = rejR.getRowObjects().map((r) => ({
        recordType: String(r.record_type) as RejectedRecord['recordType'],
        recordId: String(r.record_id),
        index: Number(r.row_index),
        code: String(r.code),
        reason: String(r.reason),
      }));

      // Authoritative bounded pushdown evaluation
      const scoped = await queryOrderPushdownInputs(conn, paths, order, orderFills);
      const analysis = evaluateOrderExecution({
        manifest: paths.manifest,
        order,
        fills: orderFills,
        quotes: scoped.quotes,
        marketTrades: scoped.marketTrades,
        l2Snapshots: scoped.l2Snapshots,
      });

      // Bounded SQL pushdown for chart display window (capped at 1,500 rows per series)
      const endWindowMs = analysis.lastFillTimeMs ?? order.submissionTimeMs;
      const execSpanMs = Math.max(100, endWindowMs - order.submissionTimeMs);
      const chartStartMs = Math.min(
        order.submissionTimeMs - Math.max(200, Math.round(execSpanMs * 0.5)),
        analysis.arrivalQuote
          ? analysis.arrivalQuote.receiptTimeMs - 50
          : order.submissionTimeMs - 200,
      );
      const chartEndMs = endWindowMs + Math.max(220, Math.round(execSpanMs * 0.5));

      const [chartQuotesR, chartTradesR] = await Promise.all([
        conn.runAndReadAll(
          `SELECT * FROM read_parquet(${sqlPathLiteral(paths.quotesParquet)})
           WHERE venue = $1
             AND instrument = $2
             AND receipt_time_ms >= $3
             AND receipt_time_ms <= $4
           ORDER BY receipt_time_ms ASC, ingestion_seq ASC, quote_id ASC
           LIMIT 1500`,
          [order.venue, order.instrument, BigInt(chartStartMs), BigInt(chartEndMs)],
        ),
        conn.runAndReadAll(
          `SELECT * FROM read_parquet(${sqlPathLiteral(paths.marketTradesParquet)})
           WHERE venue = $1
             AND instrument = $2
             AND receipt_time_ms >= $3
             AND receipt_time_ms <= $4
           ORDER BY receipt_time_ms ASC, ingestion_seq ASC, trade_id ASC
           LIMIT 1500`,
          [order.venue, order.instrument, BigInt(chartStartMs), BigInt(chartEndMs)],
        ),
      ]);

      const quoteDisplayMap = new Map<string, MarketQuote>();
      for (const row of chartQuotesR.getRowObjects()) {
        const q = mapQuoteRow(row);
        quoteDisplayMap.set(q.quoteId, q);
      }
      for (const ex of analysis.excludedLateQuotes) {
        quoteDisplayMap.set(ex.quote.quoteId, ex.quote);
      }
      const chartQuotes = Array.from(quoteDisplayMap.values()).sort((a, b) =>
        a.receiptTimeMs !== b.receiptTimeMs
          ? a.receiptTimeMs - b.receiptTimeMs
          : a.ingestionSeq - b.ingestionSeq,
      );
      const chartTrades = chartTradesR.getRowObjects().map(mapTradeRow);

      return {
        manifest: paths.manifest,
        analysis,
        timeline: buildTimelineForOrder({
          order,
          analysis,
          quotes: chartQuotes,
          marketTrades: chartTrades,
          totalQuotesInDataset: paths.counts.quotes,
          totalTradesInDataset: paths.counts.marketTrades,
        }),
        rejectedAtIngest,
      };
    });
  }

  async getTelemetryChunk(
    datasetId: string,
    offset: number,
    limit: number,
  ): Promise<TelemetryChunkResponse> {
    const paths = await this.getDatasetPaths(datasetId);
    const boundedOffset = Math.max(0, offset);
    const boundedLimit = Math.min(2000, Math.max(1, limit));

    const { quotes, trades } = await this.store.withConnection(async (conn) => {
      const [quoteR, tradeR] = await Promise.all([
        conn.runAndReadAll(
          `SELECT * FROM read_parquet(${sqlPathLiteral(paths.quotesParquet)})
           ORDER BY receipt_time_ms ASC, ingestion_seq ASC
           LIMIT $1 OFFSET $2`,
          [BigInt(boundedLimit), BigInt(boundedOffset)],
        ),
        conn.runAndReadAll(
          `SELECT * FROM read_parquet(${sqlPathLiteral(paths.marketTradesParquet)})
           ORDER BY receipt_time_ms ASC, ingestion_seq ASC
           LIMIT $1 OFFSET $2`,
          [BigInt(boundedLimit), BigInt(boundedOffset)],
        ),
      ]);
      return {
        quotes: quoteR.getRowObjects().map(mapQuoteRow),
        trades: tradeR.getRowObjects().map(mapTradeRow),
      };
    });

    return {
      datasetId,
      totalQuotes: paths.counts.quotes,
      totalTrades: paths.counts.marketTrades,
      offset: boundedOffset,
      limit: boundedLimit,
      quotes,
      trades,
      hasMore:
        boundedOffset + boundedLimit < Math.max(paths.counts.quotes, paths.counts.marketTrades),
    };
  }
}
