import type {
  DatasetManifest,
  MarketQuote,
  MarketTrade,
  OrderExecutionAnalysis,
  RejectedRecord,
} from '@ew/domain';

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

export interface CustomEvaluateResponse {
  readonly manifest: DatasetManifest;
  readonly orders: OrderSummaryItem[];
  readonly drilldowns: Record<string, OrderDrilldownResponse>;
  readonly rejectedRecords: readonly RejectedRecord[];
  readonly counts: {
    readonly orders: number;
    readonly fills: number;
    readonly quotes: number;
    readonly marketTrades: number;
    readonly l2Snapshots: number;
  };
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

export interface ApiErrorPayload {
  readonly error?: {
    readonly code?: string;
    readonly message?: string;
  };
}
