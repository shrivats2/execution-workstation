export type SchemaVersion = '1.0';
export const SUPPORTED_SCHEMA_VERSION: SchemaVersion = '1.0';

export type OrderSide = 'BUY' | 'SELL';
export type AggressorSide = 'BUY' | 'SELL' | 'UNKNOWN';
export type LiquidityRole = 'MAKER' | 'TAKER' | 'UNKNOWN';

export type DatasetProvenance =
  | 'HAND_AUDITED_FIXTURE'
  | 'SYNTHETIC_FIXTURE'
  | 'RECORDED_CAPTURE'
  | 'SIMULATED_BURST';

export type ClockBasis = 'LOCAL_RECEIPT_UTC_MS';
export type TimestampPrecision = 'MILLISECOND';

export type MissingReasonCode =
  | 'MISSING_BENCHMARK_QUOTE'
  | 'INVALID_BENCHMARK_QUOTE'
  | 'STALE_BENCHMARK_QUOTE'
  | 'ZERO_FILLS'
  | 'NO_ELIGIBLE_INTERVAL_PRINTS'
  | 'UNSUPPORTED_FEE_CURRENCY'
  | 'CONFLICTING_DUPLICATE_ID'
  | 'FILL_ORDER_MISMATCH'
  | 'FILL_BEFORE_SUBMISSION';

export interface TypedReason {
  readonly code: MissingReasonCode;
  readonly severity: 'ERROR' | 'WARNING' | 'INFO';
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean>>;
}

export interface InstrumentSpec {
  readonly symbol: string;
  readonly baseAsset: string;
  readonly quoteCurrency: string;
  readonly units: string;
  readonly multiplier: string;
  readonly tickSize: string;
  readonly lotSize: string;
}

export interface DatasetDigest {
  readonly algorithm: 'SHA-256';
  readonly value: string;
}

export interface DatasetManifest {
  readonly schemaVersion: string;
  readonly datasetId: string;
  readonly title: string;
  readonly description: string;
  readonly provenance: DatasetProvenance;
  readonly source: string;
  readonly sourceLicense: string;
  readonly session: string;
  readonly venue: string;
  readonly instrument: InstrumentSpec;
  readonly timestampPrecision: TimestampPrecision;
  readonly clockBasis: ClockBasis;
  readonly maxQuoteAgeMs: number;
  readonly digest: DatasetDigest;
}

export interface ParentOrder {
  readonly orderId: string;
  readonly venue: string;
  readonly instrument: string;
  readonly side: OrderSide;
  readonly submittedQuantity: string;
  readonly submissionTimeMs: number;
  readonly orderType: 'LIMIT' | 'MARKET' | 'IOC' | 'TWAP_SLICE';
  readonly note?: string;
}

export interface OrderFill {
  readonly orderId: string;
  readonly venueFillId: string;
  readonly instrument: string;
  readonly side: OrderSide;
  readonly quantity: string;
  readonly price: string;
  readonly feeAmount: string;
  readonly feeCurrency: string;
  readonly eventTimeMs: number;
  readonly receiptTimeMs: number;
  readonly ingestionSeq: number;
  readonly liquidityRole?: LiquidityRole;
}

export interface MarketQuote {
  readonly quoteId: string;
  readonly venue: string;
  readonly instrument: string;
  readonly bidPrice: string;
  readonly bidSize: string;
  readonly askPrice: string;
  readonly askSize: string;
  readonly eventTimeMs: number;
  readonly receiptTimeMs: number;
  readonly ingestionSeq: number;
}

export interface MarketTrade {
  readonly tradeId: string;
  readonly venue: string;
  readonly instrument: string;
  readonly price: string;
  readonly quantity: string;
  readonly aggressorSide: AggressorSide;
  readonly eventTimeMs: number;
  readonly receiptTimeMs: number;
  readonly ingestionSeq: number;
}

export interface L2PriceLevel {
  readonly price: string;
  readonly size: string;
}

export interface L2OrderBookSnapshot {
  readonly snapshotId: string;
  readonly venue: string;
  readonly instrument: string;
  readonly eventTimeMs: number;
  readonly receiptTimeMs: number;
  readonly ingestionSeq: number;
  readonly bids: readonly L2PriceLevel[];
  readonly asks: readonly L2PriceLevel[];
}

export interface L2BookWalkLevel {
  readonly levelIndex: number;
  readonly price: string;
  readonly availableSize: string;
  readonly consumedSize: string;
  readonly cumulativeSize: string;
  readonly levelNotionalQuote: string;
}

export interface L2BookWalkAnalysis {
  readonly status: 'AVAILABLE' | 'UNAVAILABLE';
  readonly snapshotId: string | null;
  readonly snapshotReceiptTimeMs: number | null;
  readonly snapshotAgeMs: number | null;
  readonly targetQuantity: string;
  readonly walkedQuantity: string;
  readonly unfilledQuantity: string;
  readonly depthExhausted: boolean;
  readonly levelsConsumed: number;
  readonly bookWalkVwapPrice: string | null;
  readonly bookWalkImpactVsArrivalBps: string | null;
  readonly actualVsBookWalkBps: string | null;
  readonly levels: readonly L2BookWalkLevel[];
  readonly reason?: string;
}

export interface PrevailingQuoteSnapshot {
  readonly quoteId: string;
  readonly bidPrice: string;
  readonly askPrice: string;
  readonly midpoint: string;
  readonly spreadBps: string;
  readonly eventTimeMs: number;
  readonly receiptTimeMs: number;
  readonly ingestionSeq: number;
  readonly quoteAgeMs: number;
  readonly isStale: boolean;
}

export interface EvaluatedFill {
  readonly venueFillId: string;
  readonly orderId: string;
  readonly instrument: string;
  readonly side: OrderSide;
  readonly quantity: string;
  readonly price: string;
  readonly notionalQuote: string;
  readonly feeAmount: string;
  readonly feeCurrency: string;
  readonly eventTimeMs: number;
  readonly receiptTimeMs: number;
  readonly ingestionSeq: number;
  readonly liquidityRole: LiquidityRole;
  readonly prevailingQuote: PrevailingQuoteSnapshot | null;
  readonly slippageVsArrivalBps: string | null;
  readonly slippageVsPrevailingMidBps: string | null;
}

export interface FillConflictRecord {
  readonly venueFillId: string;
  readonly existing: OrderFill;
  readonly conflicting: OrderFill;
  readonly differingFields: readonly string[];
}

export interface ExcludedLateQuote {
  readonly quote: MarketQuote;
  readonly midpoint: string;
  readonly reason: 'ARRIVED_AFTER_SUBMISSION';
  readonly eventTimeDeltaMs: number;
  readonly receiptTimeDeltaMs: number;
}

export interface BenchmarkOutcome {
  readonly status: 'AVAILABLE' | 'UNAVAILABLE';
  readonly benchmarkKind: 'ARRIVAL_MIDPOINT' | 'INTERVAL_VWAP';
  readonly benchmarkPrice: string | null;
  readonly benchmarkPriceExact: string | null;
  readonly priceCostBps: string | null;
  readonly priceCostBpsExact: string | null;
  readonly feeCostBps: string | null;
  readonly feeCostBpsExact: string | null;
  readonly allInCostBps: string | null;
  readonly allInCostBpsExact: string | null;
  readonly feeStatus: 'AVAILABLE' | 'UNAVAILABLE';
  readonly reasonCodes: readonly MissingReasonCode[];
}

export type ExecutionStatus = 'FILLED' | 'PARTIAL' | 'UNFILLED' | 'OVERFILLED' | 'CONFLICT';

export interface OrderExecutionAnalysis {
  readonly datasetId: string;
  readonly order: ParentOrder;
  readonly instrument: InstrumentSpec;
  readonly venue: string;
  readonly clockBasis: ClockBasis;
  readonly maxQuoteAgeMs: number;
  readonly executionStatus: ExecutionStatus;
  readonly submittedQuantity: string;
  readonly filledQuantity: string;
  readonly residualQuantity: string;
  readonly fillRatio: string;
  readonly fillPercentage: string;
  readonly fillAveragePrice: string | null;
  readonly fillAveragePriceExact: string | null;
  readonly totalSignedFeeQuote: string | null;
  readonly feeCurrency: string | null;
  readonly lastFillTimeMs: number | null;
  readonly executionWindowMs: number | null;
  readonly arrivalQuote: PrevailingQuoteSnapshot | null;
  readonly arrivalBenchmark: BenchmarkOutcome;
  readonly intervalVwapBenchmark: BenchmarkOutcome;
  readonly intervalMarketPrintCount: number;
  readonly intervalMarketVolume: string;
  readonly missingReasons: readonly TypedReason[];
  readonly auditNotices: readonly string[];
  readonly duplicateFillsIgnored: number;
  readonly invalidQuotesSkipped: number;
  readonly conflictingFills: readonly FillConflictRecord[];
  readonly excludedLateQuotes: readonly ExcludedLateQuote[];
  readonly fills: readonly EvaluatedFill[];
  readonly eligibleIntervalPrints: readonly MarketTrade[];
  readonly l2BookWalk: L2BookWalkAnalysis;
  readonly benchmarkPolicy: {
    readonly arrivalPolicy: string;
    readonly intervalVwapPolicy: string;
    readonly costFormula: string;
    readonly roundingPolicy: string;
  };
}
