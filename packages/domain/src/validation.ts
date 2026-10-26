import { ExactRational, DomainParseError } from './decimal.js';
import {
  SUPPORTED_SCHEMA_VERSION,
  type DatasetManifest,
  type MarketQuote,
  type MarketTrade,
  type OrderFill,
  type ParentOrder,
} from './types.js';

export interface RejectedRecord {
  readonly recordType: 'manifest' | 'order' | 'fill' | 'quote' | 'marketTrade';
  readonly recordId: string;
  readonly index: number;
  readonly code: string;
  readonly reason: string;
}

export interface BoundaryDatasetInput {
  readonly manifest: unknown;
  readonly orders: unknown[];
  readonly fills: unknown[];
  readonly quotes: unknown[];
  readonly marketTrades: unknown[];
}

export interface ValidatedDataset {
  readonly manifest: DatasetManifest;
  readonly orders: readonly ParentOrder[];
  readonly fills: readonly OrderFill[];
  readonly quotes: readonly MarketQuote[];
  readonly marketTrades: readonly MarketTrade[];
  readonly rejectedRecords: readonly RejectedRecord[];
}

export class DatasetValidationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'DatasetValidationError';
    this.code = code;
  }
}

const MAX_RECORDS_PER_TABLE = 250_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(val: unknown, field: string): string {
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new DatasetValidationError('INVALID_FIELD', `Field "${field}" must be a non-empty string`);
  }
  return val.trim();
}

function asSafeInt(val: unknown, field: string, min = 0): number {
  if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < min) {
    throw new DatasetValidationError(
      'INVALID_FIELD',
      `Field "${field}" must be a safe integer >= ${min}`,
    );
  }
  return val;
}

function asPositiveDecimalString(val: unknown, field: string): string {
  const s = asNonEmptyString(val, field);
  try {
    const r = ExactRational.parse(s);
    if (!r.isPositive()) {
      throw new DatasetValidationError('NON_POSITIVE_VALUE', `Field "${field}" must be > 0`);
    }
    return s;
  } catch (err) {
    if (err instanceof DomainParseError) {
      throw new DatasetValidationError('INVALID_DECIMAL', err.message);
    }
    throw err;
  }
}

function asNonNegativeDecimalString(val: unknown, field: string): string {
  const s = asNonEmptyString(val, field);
  try {
    const r = ExactRational.parse(s);
    if (r.isNegative()) {
      throw new DatasetValidationError('NEGATIVE_VALUE', `Field "${field}" must be >= 0`);
    }
    return s;
  } catch (err) {
    if (err instanceof DomainParseError) {
      throw new DatasetValidationError('INVALID_DECIMAL', err.message);
    }
    throw err;
  }
}

function asSignedDecimalString(val: unknown, field: string): string {
  const s = asNonEmptyString(val, field);
  try {
    ExactRational.parse(s);
    return s;
  } catch (err) {
    if (err instanceof DomainParseError) {
      throw new DatasetValidationError('INVALID_DECIMAL', err.message);
    }
    throw err;
  }
}

export function validateManifest(raw: unknown): DatasetManifest {
  if (!isRecord(raw)) {
    throw new DatasetValidationError('INVALID_MANIFEST', 'Manifest must be a JSON object');
  }
  const schemaVersion = asNonEmptyString(raw.schemaVersion, 'schemaVersion');
  if (schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
    throw new DatasetValidationError(
      'UNSUPPORTED_SCHEMA_VERSION',
      `Unsupported schemaVersion "${schemaVersion}". Supported versions: ["${SUPPORTED_SCHEMA_VERSION}"]. Upgrade or regenerate fixture before ingesting.`,
    );
  }

  const provenance = asNonEmptyString(raw.provenance, 'provenance');
  if (
    provenance !== 'HAND_AUDITED_FIXTURE' &&
    provenance !== 'SYNTHETIC_FIXTURE' &&
    provenance !== 'RECORDED_CAPTURE' &&
    provenance !== 'SIMULATED_BURST'
  ) {
    throw new DatasetValidationError('INVALID_MANIFEST', `Unknown provenance "${provenance}"`);
  }

  const timestampPrecision = asNonEmptyString(raw.timestampPrecision, 'timestampPrecision');
  if (timestampPrecision !== 'MILLISECOND') {
    throw new DatasetValidationError(
      'UNSUPPORTED_TIMESTAMP_PRECISION',
      `Unsupported timestampPrecision "${timestampPrecision}". Expected "MILLISECOND".`,
    );
  }

  const clockBasis = asNonEmptyString(raw.clockBasis, 'clockBasis');
  if (clockBasis !== 'LOCAL_RECEIPT_UTC_MS') {
    throw new DatasetValidationError(
      'UNSUPPORTED_CLOCK_BASIS',
      `Unsupported clockBasis "${clockBasis}". Expected "LOCAL_RECEIPT_UTC_MS".`,
    );
  }

  if (!isRecord(raw.instrument)) {
    throw new DatasetValidationError('INVALID_MANIFEST', 'Manifest.instrument must be an object');
  }
  if (!isRecord(raw.digest)) {
    throw new DatasetValidationError('INVALID_MANIFEST', 'Manifest.digest must be an object');
  }
  const digestAlgo = asNonEmptyString(raw.digest.algorithm, 'digest.algorithm');
  if (digestAlgo !== 'SHA-256') {
    throw new DatasetValidationError(
      'UNSUPPORTED_DIGEST_ALGORITHM',
      `Unsupported digest algorithm "${digestAlgo}"`,
    );
  }

  return {
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    datasetId: asNonEmptyString(raw.datasetId, 'datasetId'),
    title: asNonEmptyString(raw.title, 'title'),
    description: asNonEmptyString(raw.description, 'description'),
    provenance,
    source: asNonEmptyString(raw.source, 'source'),
    sourceLicense: asNonEmptyString(raw.sourceLicense, 'sourceLicense'),
    session: asNonEmptyString(raw.session, 'session'),
    venue: asNonEmptyString(raw.venue, 'venue'),
    instrument: {
      symbol: asNonEmptyString(raw.instrument.symbol, 'instrument.symbol'),
      baseAsset: asNonEmptyString(raw.instrument.baseAsset, 'instrument.baseAsset'),
      quoteCurrency: asNonEmptyString(raw.instrument.quoteCurrency, 'instrument.quoteCurrency'),
      units: asNonEmptyString(raw.instrument.units, 'instrument.units'),
      multiplier: asPositiveDecimalString(raw.instrument.multiplier, 'instrument.multiplier'),
      tickSize: asPositiveDecimalString(raw.instrument.tickSize, 'instrument.tickSize'),
      lotSize: asPositiveDecimalString(raw.instrument.lotSize, 'instrument.lotSize'),
    },
    timestampPrecision: 'MILLISECOND',
    clockBasis: 'LOCAL_RECEIPT_UTC_MS',
    maxQuoteAgeMs: asSafeInt(raw.maxQuoteAgeMs, 'maxQuoteAgeMs', 0),
    digest: {
      algorithm: 'SHA-256',
      value: asNonEmptyString(raw.digest.value, 'digest.value'),
    },
  };
}

export function validateDatasetAtBoundary(input: BoundaryDatasetInput): ValidatedDataset {
  const manifest = validateManifest(input.manifest);

  for (const [name, arr] of [
    ['orders', input.orders],
    ['fills', input.fills],
    ['quotes', input.quotes],
    ['marketTrades', input.marketTrades],
  ] as const) {
    if (!Array.isArray(arr)) {
      throw new DatasetValidationError('INVALID_INPUT', `"${name}" must be an array`);
    }
    if (arr.length > MAX_RECORDS_PER_TABLE) {
      throw new DatasetValidationError(
        'DATASET_TOO_LARGE',
        `"${name}" has ${arr.length} rows, exceeding bound ${MAX_RECORDS_PER_TABLE}`,
      );
    }
  }

  const rejectedRecords: RejectedRecord[] = [];
  const orders: ParentOrder[] = [];
  const fills: OrderFill[] = [];
  const quotes: MarketQuote[] = [];
  const marketTrades: MarketTrade[] = [];

  input.orders.forEach((raw, index) => {
    const id = isRecord(raw) && typeof raw.orderId === 'string' ? raw.orderId : `orders[${index}]`;
    try {
      if (!isRecord(raw)) throw new DatasetValidationError('INVALID_ROW', 'Order must be object');
      const side = asNonEmptyString(raw.side, 'side');
      if (side !== 'BUY' && side !== 'SELL') {
        throw new DatasetValidationError('INVALID_SIDE', `Invalid side "${side}"`);
      }
      const orderType = asNonEmptyString(raw.orderType, 'orderType');
      if (
        orderType !== 'LIMIT' &&
        orderType !== 'MARKET' &&
        orderType !== 'IOC' &&
        orderType !== 'TWAP_SLICE'
      ) {
        throw new DatasetValidationError('INVALID_ORDER_TYPE', `Invalid orderType "${orderType}"`);
      }
      const order: ParentOrder = {
        orderId: asNonEmptyString(raw.orderId, 'orderId'),
        venue: asNonEmptyString(raw.venue, 'venue'),
        instrument: asNonEmptyString(raw.instrument, 'instrument'),
        side,
        submittedQuantity: asPositiveDecimalString(raw.submittedQuantity, 'submittedQuantity'),
        submissionTimeMs: asSafeInt(raw.submissionTimeMs, 'submissionTimeMs', 0),
        orderType,
        ...(typeof raw.note === 'string' && raw.note.trim().length > 0
          ? { note: raw.note.trim() }
          : {}),
      };
      orders.push(order);
    } catch (err) {
      const code = err instanceof DatasetValidationError ? err.code : 'INVALID_ROW';
      const reason = err instanceof Error ? err.message : String(err);
      rejectedRecords.push({ recordType: 'order', recordId: id, index, code, reason });
    }
  });

  input.fills.forEach((raw, index) => {
    const id =
      isRecord(raw) && typeof raw.venueFillId === 'string' ? raw.venueFillId : `fills[${index}]`;
    try {
      if (!isRecord(raw)) throw new DatasetValidationError('INVALID_ROW', 'Fill must be object');
      const side = asNonEmptyString(raw.side, 'side');
      if (side !== 'BUY' && side !== 'SELL') {
        throw new DatasetValidationError('INVALID_SIDE', `Invalid side "${side}"`);
      }
      const rawRole = raw.liquidityRole;
      let liquidityRole: 'MAKER' | 'TAKER' | 'UNKNOWN' = 'UNKNOWN';
      if (rawRole !== undefined) {
        if (rawRole === 'MAKER' || rawRole === 'TAKER' || rawRole === 'UNKNOWN') {
          liquidityRole = rawRole;
        } else {
          throw new DatasetValidationError('INVALID_FIELD', `Invalid liquidityRole "${String(rawRole)}"`);
        }
      }
      fills.push({
        orderId: asNonEmptyString(raw.orderId, 'orderId'),
        venueFillId: asNonEmptyString(raw.venueFillId, 'venueFillId'),
        instrument: asNonEmptyString(raw.instrument, 'instrument'),
        side,
        quantity: asPositiveDecimalString(raw.quantity, 'quantity'),
        price: asPositiveDecimalString(raw.price, 'price'),
        feeAmount: asSignedDecimalString(raw.feeAmount, 'feeAmount'),
        feeCurrency: asNonEmptyString(raw.feeCurrency, 'feeCurrency'),
        eventTimeMs: asSafeInt(raw.eventTimeMs, 'eventTimeMs', 0),
        receiptTimeMs: asSafeInt(raw.receiptTimeMs, 'receiptTimeMs', 0),
        ingestionSeq: asSafeInt(raw.ingestionSeq, 'ingestionSeq', 0),
        liquidityRole,
      });
    } catch (err) {
      const code = err instanceof DatasetValidationError ? err.code : 'INVALID_ROW';
      const reason = err instanceof Error ? err.message : String(err);
      rejectedRecords.push({ recordType: 'fill', recordId: id, index, code, reason });
    }
  });

  input.quotes.forEach((raw, index) => {
    const id = isRecord(raw) && typeof raw.quoteId === 'string' ? raw.quoteId : `quotes[${index}]`;
    try {
      if (!isRecord(raw)) throw new DatasetValidationError('INVALID_ROW', 'Quote must be object');
      const bidPrice = asPositiveDecimalString(raw.bidPrice, 'bidPrice');
      const askPrice = asPositiveDecimalString(raw.askPrice, 'askPrice');
      const bidSize = asNonNegativeDecimalString(raw.bidSize, 'bidSize');
      const askSize = asNonNegativeDecimalString(raw.askSize, 'askSize');
      if (ExactRational.parse(bidPrice).cmp(ExactRational.parse(askPrice)) > 0) {
        throw new DatasetValidationError(
          'CROSSED_QUOTE',
          `Crossed quote rejected: bid ${bidPrice} > ask ${askPrice}`,
        );
      }
      quotes.push({
        quoteId: asNonEmptyString(raw.quoteId, 'quoteId'),
        venue: asNonEmptyString(raw.venue, 'venue'),
        instrument: asNonEmptyString(raw.instrument, 'instrument'),
        bidPrice,
        bidSize,
        askPrice,
        askSize,
        eventTimeMs: asSafeInt(raw.eventTimeMs, 'eventTimeMs', 0),
        receiptTimeMs: asSafeInt(raw.receiptTimeMs, 'receiptTimeMs', 0),
        ingestionSeq: asSafeInt(raw.ingestionSeq, 'ingestionSeq', 0),
      });
    } catch (err) {
      const code = err instanceof DatasetValidationError ? err.code : 'INVALID_ROW';
      const reason = err instanceof Error ? err.message : String(err);
      rejectedRecords.push({ recordType: 'quote', recordId: id, index, code, reason });
    }
  });

  input.marketTrades.forEach((raw, index) => {
    const id =
      isRecord(raw) && typeof raw.tradeId === 'string' ? raw.tradeId : `marketTrades[${index}]`;
    try {
      if (!isRecord(raw)) {
        throw new DatasetValidationError('INVALID_ROW', 'MarketTrade must be object');
      }
      const aggressorSide = asNonEmptyString(raw.aggressorSide, 'aggressorSide');
      if (aggressorSide !== 'BUY' && aggressorSide !== 'SELL' && aggressorSide !== 'UNKNOWN') {
        throw new DatasetValidationError(
          'INVALID_FIELD',
          `Invalid aggressorSide "${aggressorSide}"`,
        );
      }
      marketTrades.push({
        tradeId: asNonEmptyString(raw.tradeId, 'tradeId'),
        venue: asNonEmptyString(raw.venue, 'venue'),
        instrument: asNonEmptyString(raw.instrument, 'instrument'),
        price: asPositiveDecimalString(raw.price, 'price'),
        quantity: asPositiveDecimalString(raw.quantity, 'quantity'),
        aggressorSide,
        eventTimeMs: asSafeInt(raw.eventTimeMs, 'eventTimeMs', 0),
        receiptTimeMs: asSafeInt(raw.receiptTimeMs, 'receiptTimeMs', 0),
        ingestionSeq: asSafeInt(raw.ingestionSeq, 'ingestionSeq', 0),
      });
    } catch (err) {
      const code = err instanceof DatasetValidationError ? err.code : 'INVALID_ROW';
      const reason = err instanceof Error ? err.message : String(err);
      rejectedRecords.push({ recordType: 'marketTrade', recordId: id, index, code, reason });
    }
  });

  return {
    manifest,
    orders,
    fills,
    quotes,
    marketTrades,
    rejectedRecords,
  };
}
