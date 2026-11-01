import {
  ExactRational,
  evaluateOrderExecution,
  type DatasetManifest,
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
          p.order_count,
          p.fill_count,
          p.quote_count,
          p.market_trade_count,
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
        },
        lastRunId: row.last_run_id !== null ? String(row.last_run_id) : null,
      }));
    });
  }

  private async getDatasetPaths(datasetId: string): Promise<RegistryPaths> {
    return this.store.withConnection(async (conn) => {
      const reader = await conn.runAndReadAll(
        `SELECT m.manifest_json, p.orders_parquet, p.fills_parquet, p.quotes_parquet,
                p.market_trades_parquet, p.order_count, p.fill_count, p.quote_count, p.market_trade_count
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
        counts: {
          orders: Number(row.order_count),
          fills: Number(row.fill_count),
          quotes: Number(row.quote_count),
          marketTrades: Number(row.market_trade_count),
        },
      };
    });
  }

  async listOrders(datasetId: string): Promise<{
    manifest: DatasetManifest;
    orders: OrderSummaryItem[];
  }> {
    const paths = await this.getDatasetPaths(datasetId);
    const { orders, fills, quotes, marketTrades } = await this.store.withConnection(async (conn) => {
      const [ordR, fillR, quoteR, tradeR] = await Promise.all([
        conn.runAndReadAll(`SELECT * FROM read_parquet(${sqlPathLiteral(paths.ordersParquet)})`),
        conn.runAndReadAll(`SELECT * FROM read_parquet(${sqlPathLiteral(paths.fillsParquet)})`),
        conn.runAndReadAll(`SELECT * FROM read_parquet(${sqlPathLiteral(paths.quotesParquet)})`),
        conn.runAndReadAll(
          `SELECT * FROM read_parquet(${sqlPathLiteral(paths.marketTradesParquet)})`,
        ),
      ]);
      return {
        orders: ordR.getRowObjects().map(mapOrderRow),
        fills: fillR.getRowObjects().map(mapFillRow),
        quotes: quoteR.getRowObjects().map(mapQuoteRow),
        marketTrades: tradeR.getRowObjects().map(mapTradeRow),
      };
    });

    const summaries: OrderSummaryItem[] = orders.map((order) => {
      const analysis = evaluateOrderExecution({
        manifest: paths.manifest,
        order,
        fills,
        quotes,
        marketTrades,
      });

      return {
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
      };
    });

    return {
      manifest: paths.manifest,
      orders: summaries,
    };
  }

  async getOrderDrilldown(datasetId: string, orderId: string): Promise<OrderDrilldownResponse> {
    const paths = await this.getDatasetPaths(datasetId);
    const { order, fills, quotes, marketTrades, rejectedAtIngest } =
      await this.store.withConnection(async (conn) => {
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

        const [fillR, quoteR, tradeR, rejR] = await Promise.all([
          conn.runAndReadAll(
            `SELECT * FROM read_parquet(${sqlPathLiteral(paths.fillsParquet)}) WHERE order_id = $1`,
            [orderId],
          ),
          conn.runAndReadAll(`SELECT * FROM read_parquet(${sqlPathLiteral(paths.quotesParquet)})`),
          conn.runAndReadAll(
            `SELECT * FROM read_parquet(${sqlPathLiteral(paths.marketTradesParquet)})`,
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

        return {
          order: mapOrderRow(ordRow),
          fills: fillR.getRowObjects().map(mapFillRow),
          quotes: quoteR.getRowObjects().map(mapQuoteRow),
          marketTrades: tradeR.getRowObjects().map(mapTradeRow),
          rejectedAtIngest: rejR.getRowObjects().map((r) => ({
            recordType: String(r.record_type) as RejectedRecord['recordType'],
            recordId: String(r.record_id),
            index: Number(r.row_index),
            code: String(r.code),
            reason: String(r.reason),
          })),
        };
      });

    const analysis = evaluateOrderExecution({
      manifest: paths.manifest,
      order,
      fills,
      quotes,
      marketTrades,
    });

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
      manifest: paths.manifest,
      analysis,
      timeline: {
        submissionTimeMs: order.submissionTimeMs,
        lastFillTimeMs: analysis.lastFillTimeMs,
        quotes: downsamplePreserveEndpoints(timelineQuotesRaw, 450),
        trades: downsamplePreserveEndpoints(timelineTradesRaw, 350),
        totalQuotesInDataset: paths.counts.quotes,
        totalTradesInDataset: paths.counts.marketTrades,
      },
      rejectedAtIngest,
    };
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
