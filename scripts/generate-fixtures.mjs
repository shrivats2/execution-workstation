import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const FIXTURES_DIR = path.join(REPO_ROOT, 'fixtures');

const BASE_TIME = 1_764_496_800_000; // 2025-11-30T10:00:00.000Z

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function toJsonl(rows) {
  if (rows.length === 0) return '';
  return `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;
}

function computeDigestFromStrings(filesMap) {
  const hash = crypto.createHash('sha256');
  for (const fileName of ['orders.jsonl', 'fills.jsonl', 'quotes.jsonl', 'market_trades.jsonl']) {
    const normalized = filesMap[fileName].replace(/\r\n/g, '\n');
    hash.update(`FILE:${fileName}\n`);
    hash.update(normalized);
    if (!normalized.endsWith('\n')) {
      hash.update('\n');
    }
  }
  return hash.digest('hex');
}

async function writeDataset(datasetId, manifestBase, data) {
  const dir = path.join(FIXTURES_DIR, datasetId);
  await fs.mkdir(dir, { recursive: true });

  const files = {
    'orders.jsonl': toJsonl(data.orders),
    'fills.jsonl': toJsonl(data.fills),
    'quotes.jsonl': toJsonl(data.quotes),
    'market_trades.jsonl': toJsonl(data.marketTrades),
  };

  const digestValue = computeDigestFromStrings(files);
  const manifest = {
    ...manifestBase,
    datasetId,
    digest: {
      algorithm: 'SHA-256',
      value: digestValue,
    },
  };

  await fs.writeFile(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  for (const [name, content] of Object.entries(files)) {
    await fs.writeFile(path.join(dir, name), content, 'utf8');
  }

  return { datasetId, digestValue };
}

function buildGoldenDataset() {
  const T0 = BASE_TIME;
  const venue = 'SIM_APEX_SPOT';
  const instrument = 'SOL-USDC';

  const orders = [
    {
      orderId: 'ORD-GOLDEN-BUY',
      venue,
      instrument,
      side: 'BUY',
      submittedQuantity: '1',
      submissionTimeMs: T0,
      orderType: 'IOC',
      note: 'Hand-audited buy (PDF page 8): loses 60 bps to arrival (65 bps all-in) while beating 101.50 market interval VWAP.',
    },
    {
      orderId: 'ORD-MIRRORED-SELL',
      venue,
      instrument,
      side: 'SELL',
      submittedQuantity: '1',
      submissionTimeMs: T0 + 1000,
      orderType: 'LIMIT',
      note: 'Hand-audited mirrored sell (PDF page 8): 60 bps price cost offset by -2 bps maker rebate = 58 bps all-in.',
    },
    {
      orderId: 'ORD-PARTIAL-TWAP',
      venue,
      instrument,
      side: 'BUY',
      submittedQuantity: '2',
      submissionTimeMs: T0 + 2000,
      orderType: 'TWAP_SLICE',
      note: 'Partial execution (50% filled: 1 of 2 SOL executed); benchmark uses executed quantity Q=1.',
    },
    {
      orderId: 'ORD-DEDUP-TIE',
      venue,
      instrument,
      side: 'BUY',
      submittedQuantity: '1',
      submissionTimeMs: T0 + 3000,
      orderType: 'IOC',
      note: 'Equal receipt-timestamp quotes broken by ingestionSeq (seq=302 wins) plus identical repeated fill deduplication.',
    },
  ];

  const fills = [
    // ORD-GOLDEN-BUY: 0.4 @ 100 and 0.6 @ 101, fee +0.05
    {
      orderId: 'ORD-GOLDEN-BUY',
      venueFillId: 'FILL-GB-1',
      instrument,
      side: 'BUY',
      quantity: '0.4',
      price: '100.00',
      feeAmount: '0.02',
      feeCurrency: 'USDC',
      eventTimeMs: T0 + 18,
      receiptTimeMs: T0 + 20,
      ingestionSeq: 105,
      liquidityRole: 'TAKER',
    },
    {
      orderId: 'ORD-GOLDEN-BUY',
      venueFillId: 'FILL-GB-2',
      instrument,
      side: 'BUY',
      quantity: '0.6',
      price: '101.00',
      feeAmount: '0.03',
      feeCurrency: 'USDC',
      eventTimeMs: T0 + 42,
      receiptTimeMs: T0 + 45,
      ingestionSeq: 109,
      liquidityRole: 'TAKER',
    },
    // ORD-MIRRORED-SELL: 0.4 @ 100 and 0.6 @ 99, rebate 0.02 (-0.02 signed)
    {
      orderId: 'ORD-MIRRORED-SELL',
      venueFillId: 'FILL-MS-1',
      instrument,
      side: 'SELL',
      quantity: '0.4',
      price: '100.00',
      feeAmount: '-0.008',
      feeCurrency: 'USDC',
      eventTimeMs: T0 + 1015,
      receiptTimeMs: T0 + 1018,
      ingestionSeq: 205,
      liquidityRole: 'MAKER',
    },
    {
      orderId: 'ORD-MIRRORED-SELL',
      venueFillId: 'FILL-MS-2',
      instrument,
      side: 'SELL',
      quantity: '0.6',
      price: '99.00',
      feeAmount: '-0.012',
      feeCurrency: 'USDC',
      eventTimeMs: T0 + 1038,
      receiptTimeMs: T0 + 1042,
      ingestionSeq: 208,
      liquidityRole: 'MAKER',
    },
    // ORD-PARTIAL-TWAP: 2 requested, 1 filled
    {
      orderId: 'ORD-PARTIAL-TWAP',
      venueFillId: 'FILL-PT-1',
      instrument,
      side: 'BUY',
      quantity: '0.4',
      price: '100.00',
      feeAmount: '0.02',
      feeCurrency: 'USDC',
      eventTimeMs: T0 + 2015,
      receiptTimeMs: T0 + 2018,
      ingestionSeq: 304,
      liquidityRole: 'TAKER',
    },
    {
      orderId: 'ORD-PARTIAL-TWAP',
      venueFillId: 'FILL-PT-2',
      instrument,
      side: 'BUY',
      quantity: '0.6',
      price: '101.00',
      feeAmount: '0.03',
      feeCurrency: 'USDC',
      eventTimeMs: T0 + 2040,
      receiptTimeMs: T0 + 2044,
      ingestionSeq: 308,
      liquidityRole: 'TAKER',
    },
    // ORD-DEDUP-TIE: identical duplicate fill delivery
    {
      orderId: 'ORD-DEDUP-TIE',
      venueFillId: 'FILL-DT-DUP',
      instrument,
      side: 'BUY',
      quantity: '1',
      price: '100.50',
      feeAmount: '0.05',
      feeCurrency: 'USDC',
      eventTimeMs: T0 + 3018,
      receiptTimeMs: T0 + 3020,
      ingestionSeq: 405,
      liquidityRole: 'TAKER',
    },
    {
      orderId: 'ORD-DEDUP-TIE',
      venueFillId: 'FILL-DT-DUP',
      instrument,
      side: 'BUY',
      quantity: '1',
      price: '100.50',
      feeAmount: '0.05',
      feeCurrency: 'USDC',
      eventTimeMs: T0 + 3018,
      receiptTimeMs: T0 + 3020,
      ingestionSeq: 405,
      liquidityRole: 'TAKER',
    },
  ];

  const quotes = [
    // Window around ORD-GOLDEN-BUY (T0)
    {
      quoteId: 'Q-GB-PRE-1',
      venue,
      instrument,
      bidPrice: '99.85',
      bidSize: '12.5',
      askPrice: '99.95',
      askSize: '14.0',
      eventTimeMs: T0 - 90,
      receiptTimeMs: T0 - 85,
      ingestionSeq: 100,
    },
    {
      quoteId: 'Q-GB-ARRIVAL',
      venue,
      instrument,
      bidPrice: '99.95',
      bidSize: '18.0',
      askPrice: '100.05',
      askSize: '16.5',
      eventTimeMs: T0 - 18,
      receiptTimeMs: T0 - 15,
      ingestionSeq: 101,
    },
    // Causality trap: exchange eventTimeMs < T0, but receiptTimeMs > T0 -> MUST NOT leak into arrival!
    {
      quoteId: 'Q-GB-LATE-TRAP',
      venue,
      instrument,
      bidPrice: '104.90',
      bidSize: '5.0',
      askPrice: '105.10',
      askSize: '5.0',
      eventTimeMs: T0 - 5,
      receiptTimeMs: T0 + 8,
      ingestionSeq: 102,
    },
    {
      quoteId: 'Q-GB-EXEC-1',
      venue,
      instrument,
      bidPrice: '99.98',
      bidSize: '10.0',
      askPrice: '100.08',
      askSize: '9.0',
      eventTimeMs: T0 + 14,
      receiptTimeMs: T0 + 18,
      ingestionSeq: 104,
    },
    {
      quoteId: 'Q-GB-EXEC-2',
      venue,
      instrument,
      bidPrice: '100.85',
      bidSize: '8.0',
      askPrice: '101.05',
      askSize: '11.0',
      eventTimeMs: T0 + 36,
      receiptTimeMs: T0 + 40,
      ingestionSeq: 108,
    },
    // Post-trade movement after T0 + 45 (excluded from arrival & execution VWAP)
    {
      quoteId: 'Q-GB-POST-1',
      venue,
      instrument,
      bidPrice: '102.20',
      bidSize: '12.0',
      askPrice: '102.40',
      askSize: '12.0',
      eventTimeMs: T0 + 85,
      receiptTimeMs: T0 + 90,
      ingestionSeq: 112,
    },
    {
      quoteId: 'Q-GB-POST-2',
      venue,
      instrument,
      bidPrice: '103.40',
      bidSize: '15.0',
      askPrice: '103.60',
      askSize: '15.0',
      eventTimeMs: T0 + 150,
      receiptTimeMs: T0 + 155,
      ingestionSeq: 114,
    },

    // Window around ORD-MIRRORED-SELL (T0 + 1000)
    {
      quoteId: 'Q-MS-PRE',
      venue,
      instrument,
      bidPrice: '100.05',
      bidSize: '20.0',
      askPrice: '100.15',
      askSize: '20.0',
      eventTimeMs: T0 + 910,
      receiptTimeMs: T0 + 915,
      ingestionSeq: 200,
    },
    {
      quoteId: 'Q-MS-ARRIVAL',
      venue,
      instrument,
      bidPrice: '99.95',
      bidSize: '14.0',
      askPrice: '100.05',
      askSize: '14.0',
      eventTimeMs: T0 + 975,
      receiptTimeMs: T0 + 980,
      ingestionSeq: 201,
    },
    {
      quoteId: 'Q-MS-EXEC-1',
      venue,
      instrument,
      bidPrice: '99.90',
      bidSize: '12.0',
      askPrice: '100.00',
      askSize: '12.0',
      eventTimeMs: T0 + 1012,
      receiptTimeMs: T0 + 1015,
      ingestionSeq: 204,
    },
    {
      quoteId: 'Q-MS-EXEC-2',
      venue,
      instrument,
      bidPrice: '98.95',
      bidSize: '16.0',
      askPrice: '99.05',
      askSize: '16.0',
      eventTimeMs: T0 + 1035,
      receiptTimeMs: T0 + 1039,
      ingestionSeq: 207,
    },
    {
      quoteId: 'Q-MS-POST',
      venue,
      instrument,
      bidPrice: '98.20',
      bidSize: '10.0',
      askPrice: '98.40',
      askSize: '10.0',
      eventTimeMs: T0 + 1115,
      receiptTimeMs: T0 + 1120,
      ingestionSeq: 210,
    },

    // Window around ORD-PARTIAL-TWAP (T0 + 2000)
    {
      quoteId: 'Q-PT-ARRIVAL',
      venue,
      instrument,
      bidPrice: '99.95',
      bidSize: '10.0',
      askPrice: '100.05',
      askSize: '10.0',
      eventTimeMs: T0 + 1985,
      receiptTimeMs: T0 + 1990,
      ingestionSeq: 301,
    },
    {
      quoteId: 'Q-PT-EXEC-1',
      venue,
      instrument,
      bidPrice: '100.90',
      bidSize: '7.0',
      askPrice: '101.00',
      askSize: '7.0',
      eventTimeMs: T0 + 2032,
      receiptTimeMs: T0 + 2036,
      ingestionSeq: 306,
    },
    {
      quoteId: 'Q-PT-POST',
      venue,
      instrument,
      bidPrice: '101.50',
      bidSize: '11.0',
      askPrice: '101.70',
      askSize: '11.0',
      eventTimeMs: T0 + 2110,
      receiptTimeMs: T0 + 2115,
      ingestionSeq: 312,
    },

    // Window around ORD-DEDUP-TIE (T0 + 3000): equal receiptTimeMs tie broken by seq
    {
      quoteId: 'Q-DT-TIE-1',
      venue,
      instrument,
      bidPrice: '99.45',
      bidSize: '8.0',
      askPrice: '99.55',
      askSize: '8.0',
      eventTimeMs: T0 + 2997,
      receiptTimeMs: T0 + 3000,
      ingestionSeq: 401,
    },
    {
      quoteId: 'Q-DT-TIE-2',
      venue,
      instrument,
      bidPrice: '99.95',
      bidSize: '8.0',
      askPrice: '100.05',
      askSize: '8.0',
      eventTimeMs: T0 + 2998,
      receiptTimeMs: T0 + 3000,
      ingestionSeq: 402,
    },
    {
      quoteId: 'Q-DT-POST',
      venue,
      instrument,
      bidPrice: '100.80',
      bidSize: '9.0',
      askPrice: '101.00',
      askSize: '9.0',
      eventTimeMs: T0 + 3080,
      receiptTimeMs: T0 + 3085,
      ingestionSeq: 410,
    },
  ];

  const marketTrades = [
    // ORD-GOLDEN-BUY window [T0, T0 + 45]: 1 @ 100 and 3 @ 102 -> VWAP 101.50
    {
      tradeId: 'TRD-GB-PRE',
      venue,
      instrument,
      price: '99.90',
      quantity: '5',
      aggressorSide: 'SELL',
      eventTimeMs: T0 - 42,
      receiptTimeMs: T0 - 40,
      ingestionSeq: 99,
    },
    {
      tradeId: 'TRD-GB-1',
      venue,
      instrument,
      price: '100.00',
      quantity: '1',
      aggressorSide: 'BUY',
      eventTimeMs: T0 + 10,
      receiptTimeMs: T0 + 12,
      ingestionSeq: 103,
    },
    {
      tradeId: 'TRD-GB-2',
      venue,
      instrument,
      price: '102.00',
      quantity: '3',
      aggressorSide: 'BUY',
      eventTimeMs: T0 + 32,
      receiptTimeMs: T0 + 35,
      ingestionSeq: 107,
    },
    {
      tradeId: 'TRD-GB-POST',
      venue,
      instrument,
      price: '103.50',
      quantity: '4',
      aggressorSide: 'BUY',
      eventTimeMs: T0 + 120,
      receiptTimeMs: T0 + 125,
      ingestionSeq: 113,
    },
    // ORD-MIRRORED-SELL window [T0+1000, T0+1042]
    {
      tradeId: 'TRD-MS-1',
      venue,
      instrument,
      price: '99.50',
      quantity: '2',
      aggressorSide: 'SELL',
      eventTimeMs: T0 + 1010,
      receiptTimeMs: T0 + 1012,
      ingestionSeq: 203,
    },
    {
      tradeId: 'TRD-MS-2',
      venue,
      instrument,
      price: '98.50',
      quantity: '2',
      aggressorSide: 'SELL',
      eventTimeMs: T0 + 1028,
      receiptTimeMs: T0 + 1030,
      ingestionSeq: 206,
    },
    // ORD-PARTIAL-TWAP window [T0+2000, T0+2044]
    {
      tradeId: 'TRD-PT-1',
      venue,
      instrument,
      price: '100.00',
      quantity: '1',
      aggressorSide: 'BUY',
      eventTimeMs: T0 + 2010,
      receiptTimeMs: T0 + 2012,
      ingestionSeq: 303,
    },
    {
      tradeId: 'TRD-PT-2',
      venue,
      instrument,
      price: '102.00',
      quantity: '3',
      aggressorSide: 'BUY',
      eventTimeMs: T0 + 2030,
      receiptTimeMs: T0 + 2032,
      ingestionSeq: 305,
    },
    // ORD-DEDUP-TIE window [T0+3000, T0+3020]
    {
      tradeId: 'TRD-DT-1',
      venue,
      instrument,
      price: '100.80',
      quantity: '2',
      aggressorSide: 'BUY',
      eventTimeMs: T0 + 3010,
      receiptTimeMs: T0 + 3012,
      ingestionSeq: 404,
    },
  ];

  const manifestBase = {
    schemaVersion: '1.0',
    title: 'Golden Audited Execution Cases (SOL-USDC)',
    description:
      'Hand-audited baseline fixture covering Buy (+65 bps), Mirrored Sell (+58 bps), Interval VWAP (101.50), Partial Fill (50%), Causality Trap, and Equal-Timestamp Deduplication.',
    provenance: 'HAND_AUDITED_FIXTURE',
    source: 'Self-authored golden verification vector (PDF pages 7-8); simulated venue SIM_APEX_SPOT',
    sourceLicense: 'MIT (self-authored portfolio artifact)',
    session: '2025-11-30T10:00:00Z/golden-audit-01',
    venue,
    instrument: {
      symbol: instrument,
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
  };

  return { manifestBase, data: { orders, fills, quotes, marketTrades } };
}

function buildDegradedDataset() {
  const T0 = BASE_TIME + 60_000;
  const venue = 'SIM_APEX_SPOT';
  const instrument = 'SOL-USDC';

  const orders = [
    {
      orderId: 'ORD-STALE-FAIL',
      venue,
      instrument,
      side: 'BUY',
      submittedQuantity: '1',
      submissionTimeMs: T0 + 10_000,
      orderType: 'IOC',
      note: 'Quote age 5001 ms > maxQuoteAgeMs 5000 ms -> STALE_BENCHMARK_QUOTE.',
    },
    {
      orderId: 'ORD-STALE-PASS',
      venue,
      instrument,
      side: 'BUY',
      submittedQuantity: '1',
      submissionTimeMs: T0 + 9_999,
      orderType: 'IOC',
      note: 'Boundary check: quote age exactly 5000 ms == maxQuoteAgeMs 5000 ms -> valid arrival benchmark.',
    },
    {
      orderId: 'ORD-MISSING-QUOTE',
      venue,
      instrument,
      side: 'BUY',
      submittedQuantity: '1',
      submissionTimeMs: T0 - 50_000,
      orderType: 'IOC',
      note: 'Submitted prior to any recorded quote -> MISSING_BENCHMARK_QUOTE.',
    },
    {
      orderId: 'ORD-ZERO-FILLS',
      venue,
      instrument,
      side: 'SELL',
      submittedQuantity: '1.5',
      submissionTimeMs: T0 + 10_000,
      orderType: 'LIMIT',
      note: 'Valid order with zero executed fills -> ZERO_FILLS (UNFILLED).',
    },
    {
      orderId: 'ORD-NO-PRINTS',
      venue,
      instrument,
      side: 'BUY',
      submittedQuantity: '1',
      submissionTimeMs: T0 + 25_000,
      orderType: 'IOC',
      note: 'No eligible market prints inside [submission, lastFill] -> NO_ELIGIBLE_INTERVAL_PRINTS.',
    },
    {
      orderId: 'ORD-UNSUPPORTED-FX',
      venue,
      instrument,
      side: 'BUY',
      submittedQuantity: '1',
      submissionTimeMs: T0 + 25_000,
      orderType: 'IOC',
      note: 'Fee settled in BTC without conversion schedule -> price cost shown (60 bps), all-in marked unavailable.',
    },
    {
      orderId: 'ORD-CONFLICT-FILL',
      venue,
      instrument,
      side: 'BUY',
      submittedQuantity: '1',
      submissionTimeMs: T0 + 25_000,
      orderType: 'IOC',
      note: 'Conflicting payload under duplicate venueFillId -> CONFLICTING_DUPLICATE_ID.',
    },
  ];

  const fills = [
    {
      orderId: 'ORD-STALE-FAIL',
      venueFillId: 'F-SF-1',
      instrument,
      side: 'BUY',
      quantity: '1',
      price: '100.60',
      feeAmount: '0.05',
      feeCurrency: 'USDC',
      eventTimeMs: T0 + 10_010,
      receiptTimeMs: T0 + 10_015,
      ingestionSeq: 10,
      liquidityRole: 'TAKER',
    },
    {
      orderId: 'ORD-STALE-PASS',
      venueFillId: 'F-SP-1',
      instrument,
      side: 'BUY',
      quantity: '1',
      price: '100.60',
      feeAmount: '0.05',
      feeCurrency: 'USDC',
      eventTimeMs: T0 + 10_008,
      receiptTimeMs: T0 + 10_012,
      ingestionSeq: 11,
      liquidityRole: 'TAKER',
    },
    {
      orderId: 'ORD-MISSING-QUOTE',
      venueFillId: 'F-MQ-1',
      instrument,
      side: 'BUY',
      quantity: '1',
      price: '100.60',
      feeAmount: '0.05',
      feeCurrency: 'USDC',
      eventTimeMs: T0 - 49_980,
      receiptTimeMs: T0 - 49_975,
      ingestionSeq: 1,
      liquidityRole: 'TAKER',
    },
    {
      orderId: 'ORD-NO-PRINTS',
      venueFillId: 'F-NP-1',
      instrument,
      side: 'BUY',
      quantity: '1',
      price: '100.60',
      feeAmount: '0.05',
      feeCurrency: 'USDC',
      eventTimeMs: T0 + 25_010,
      receiptTimeMs: T0 + 25_015,
      ingestionSeq: 20,
      liquidityRole: 'TAKER',
    },
    {
      orderId: 'ORD-UNSUPPORTED-FX',
      venueFillId: 'F-FX-1',
      instrument,
      side: 'BUY',
      quantity: '1',
      price: '100.60',
      feeAmount: '0.00001',
      feeCurrency: 'BTC',
      eventTimeMs: T0 + 25_010,
      receiptTimeMs: T0 + 25_015,
      ingestionSeq: 21,
      liquidityRole: 'TAKER',
    },
    {
      orderId: 'ORD-CONFLICT-FILL',
      venueFillId: 'F-CONFLICT-ID',
      instrument,
      side: 'BUY',
      quantity: '1',
      price: '100.00',
      feeAmount: '0.05',
      feeCurrency: 'USDC',
      eventTimeMs: T0 + 25_010,
      receiptTimeMs: T0 + 25_015,
      ingestionSeq: 22,
      liquidityRole: 'TAKER',
    },
    {
      orderId: 'ORD-CONFLICT-FILL',
      venueFillId: 'F-CONFLICT-ID',
      instrument,
      side: 'BUY',
      quantity: '1',
      price: '102.50',
      feeAmount: '0.05',
      feeCurrency: 'USDC',
      eventTimeMs: T0 + 25_010,
      receiptTimeMs: T0 + 25_016,
      ingestionSeq: 23,
      liquidityRole: 'TAKER',
    },
  ];

  const quotes = [
    // Age = 5000 ms for ORD-STALE-PASS (T0 + 9999), Age = 5001 ms for ORD-STALE-FAIL (T0 + 10000)
    {
      quoteId: 'Q-DEG-BOUNDARY',
      venue,
      instrument,
      bidPrice: '99.95',
      bidSize: '10',
      askPrice: '100.05',
      askSize: '10',
      eventTimeMs: T0 + 4_995,
      receiptTimeMs: T0 + 4_999,
      ingestionSeq: 5,
    },
    // Fresh quote at T0 + 24_990 for ORD-NO-PRINTS, ORD-UNSUPPORTED-FX, ORD-CONFLICT-FILL
    {
      quoteId: 'Q-DEG-FRESH-2',
      venue,
      instrument,
      bidPrice: '99.95',
      bidSize: '15',
      askPrice: '100.05',
      askSize: '15',
      eventTimeMs: T0 + 24_988,
      receiptTimeMs: T0 + 24_990,
      ingestionSeq: 18,
    },
  ];

  // Deliberately place trades outside [T0 + 25_000, T0 + 25_015] so ORD-NO-PRINTS has zero interval prints
  const marketTrades = [
    {
      tradeId: 'TRD-DEG-1',
      venue,
      instrument,
      price: '100.20',
      quantity: '2',
      aggressorSide: 'BUY',
      eventTimeMs: T0 + 10_005,
      receiptTimeMs: T0 + 10_008,
      ingestionSeq: 12,
    },
    {
      tradeId: 'TRD-DEG-2',
      venue,
      instrument,
      price: '101.00',
      quantity: '2',
      aggressorSide: 'BUY',
      eventTimeMs: T0 + 25_200,
      receiptTimeMs: T0 + 25_205,
      ingestionSeq: 30,
    },
  ];

  const manifestBase = {
    schemaVersion: '1.0',
    title: 'Damaged & Degraded Audit Cases (SOL-USDC)',
    description:
      'Deliberately degraded synthetic fixture exercising stale threshold boundaries (5000 vs 5001 ms), missing quotes, zero fills, empty interval prints, unsupported fee currency, and conflicting fill IDs.',
    provenance: 'SYNTHETIC_FIXTURE',
    source: 'Self-authored degraded boundary suite (PDF page 8); simulated venue SIM_APEX_SPOT',
    sourceLicense: 'MIT (self-authored portfolio artifact)',
    session: '2025-11-30T10:01:00Z/degraded-audit-01',
    venue,
    instrument: {
      symbol: instrument,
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
  };

  return { manifestBase, data: { orders, fills, quotes, marketTrades } };
}

function buildBusyBurstDataset() {
  const rng = mulberry32(20261130);
  const T0 = BASE_TIME + 300_000;
  const venue = 'SIM_APEX_SPOT';
  const instrument = 'SOL-USDC';

  const quotes = [];
  const marketTrades = [];
  const fills = [];

  // 4000 quotes + 1000 market prints = 5000 market updates over 10 seconds (2.5ms mean interval)
  let midCents = 10_000; // 100.00
  let seq = 1;
  for (let i = 0; i < 4000; i += 1) {
    const receiptTimeMs = T0 - 1000 + i * 2 + Math.floor(i / 2);
    const delta = Math.round((rng() - 0.48) * 6);
    midCents = Math.max(9_200, Math.min(11_200, midCents + delta));
    const halfSpread = 3 + Math.floor(rng() * 4);
    quotes.push({
      quoteId: `Q-BURST-${String(i).padStart(4, '0')}`,
      venue,
      instrument,
      bidPrice: ((midCents - halfSpread) / 100).toFixed(2),
      bidSize: (5 + rng() * 25).toFixed(2),
      askPrice: ((midCents + halfSpread) / 100).toFixed(2),
      askSize: (5 + rng() * 25).toFixed(2),
      eventTimeMs: receiptTimeMs - 2,
      receiptTimeMs,
      ingestionSeq: seq++,
    });

    if (i % 4 === 0) {
      marketTrades.push({
        tradeId: `T-BURST-${String(i / 4).padStart(4, '0')}`,
        venue,
        instrument,
        price: (midCents / 100).toFixed(2),
        quantity: (0.5 + rng() * 4).toFixed(2),
        aggressorSide: rng() > 0.5 ? 'BUY' : 'SELL',
        eventTimeMs: receiptTimeMs - 1,
        receiptTimeMs,
        ingestionSeq: seq++,
      });
    }
  }

  const orderTime = T0;
  const orders = [
    {
      orderId: 'ORD-BURST-TWAP',
      venue,
      instrument,
      side: 'BUY',
      submittedQuantity: '10',
      submissionTimeMs: orderTime,
      orderType: 'TWAP_SLICE',
      note: 'Simulated 5,000-update burst (4,000 quotes + 1,000 market prints) for workstation frame-time profiling.',
    },
  ];

  for (let f = 0; f < 10; f += 1) {
    const receiptTimeMs = orderTime + 500 + f * 700;
    const fillPrice = (100.2 + f * 0.12).toFixed(2);
    fills.push({
      orderId: 'ORD-BURST-TWAP',
      venueFillId: `F-BURST-${f + 1}`,
      instrument,
      side: 'BUY',
      quantity: '1',
      price: fillPrice,
      feeAmount: '0.05',
      feeCurrency: 'USDC',
      eventTimeMs: receiptTimeMs - 3,
      receiptTimeMs,
      ingestionSeq: 90_000 + f,
      liquidityRole: f % 3 === 0 ? 'MAKER' : 'TAKER',
    });
  }

  const manifestBase = {
    schemaVersion: '1.0',
    title: 'Busy Interval Burst Workload (5,000 updates)',
    description:
      'Deterministically seeded (seed=20261130) 5,000-event simulated market burst for replay throughput and browser p95 frame-time profiling.',
    provenance: 'SIMULATED_BURST',
    source: 'Deterministic PRNG fixture generator (seed 20261130); simulated burst',
    sourceLicense: 'MIT (self-authored portfolio artifact)',
    session: '2025-11-30T10:05:00Z/busy-burst-5k',
    venue,
    instrument: {
      symbol: instrument,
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
  };

  return { manifestBase, data: { orders, fills, quotes, marketTrades } };
}

async function main() {
  const golden = buildGoldenDataset();
  const degraded = buildDegradedDataset();
  const burst = buildBusyBurstDataset();

  const results = [
    await writeDataset('golden-sol-usdc-v1', golden.manifestBase, golden.data),
    await writeDataset('degraded-cases-v1', degraded.manifestBase, degraded.data),
    await writeDataset('busy-burst-5k', burst.manifestBase, burst.data),
  ];

  console.log(JSON.stringify({ generatedFixtures: results }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
