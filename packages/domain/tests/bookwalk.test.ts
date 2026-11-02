import { describe, expect, it } from 'vitest';
import {
  ExactRational,
  evaluateL2BookWalk,
  evaluateOrderExecution,
  type DatasetManifest,
  type L2OrderBookSnapshot,
} from '../src/index.js';

const T0 = 1_764_496_800_000;

const MANIFEST: DatasetManifest = {
  schemaVersion: '1.0',
  datasetId: 'l2-test-v1',
  title: 'L2 Book Walk Test',
  description: 'Unit test fixture for L2 book walk',
  provenance: 'RECORDED_CAPTURE',
  source: 'Unit test',
  sourceLicense: 'MIT',
  session: 'l2-test',
  venue: 'COINBASE_EXCHANGE',
  instrument: {
    symbol: 'SOL-USD',
    baseAsset: 'SOL',
    quoteCurrency: 'USD',
    units: 'BASE_UNITS',
    multiplier: '1',
    tickSize: '0.01',
    lotSize: '0.0001',
  },
  timestampPrecision: 'MILLISECOND',
  clockBasis: 'LOCAL_RECEIPT_UTC_MS',
  maxQuoteAgeMs: 5000,
  digest: { algorithm: 'SHA-256', value: '0'.repeat(64) },
};

describe('evaluateL2BookWalk', () => {
  it('walks multiple ask levels accurately for a BUY using exact rational math', () => {
    const snapshot: L2OrderBookSnapshot = {
      snapshotId: 'snap-1',
      venue: 'COINBASE_EXCHANGE',
      instrument: 'SOL-USD',
      eventTimeMs: T0 - 20,
      receiptTimeMs: T0 - 10,
      ingestionSeq: 1,
      bids: [
        { price: '99.90', size: '5' },
        { price: '99.80', size: '10' },
      ],
      asks: [
        { price: '100.10', size: '4' },
        { price: '100.30', size: '6' },
        { price: '101.00', size: '10' },
      ],
    };

    // Walk 10 units on asks: 4 @ 100.10 (400.4) + 6 @ 100.30 (601.8) = 1002.2 / 10 = 100.22
    // Arrival mid = 100.00 -> book-walk impact = +22.00 bps
    // Suppose actual fill avg was 100.12 -> beats L2 sweep by 10000 * (100.12 - 100.22) / 100.22 = -9.98 bps
    const walk = evaluateL2BookWalk({
      snapshots: [snapshot],
      venue: 'COINBASE_EXCHANGE',
      instrument: 'SOL-USD',
      side: 'BUY',
      targetQuantity: ExactRational.fromInt(10),
      submissionTimeMs: T0,
      maxQuoteAgeMs: 5000,
      arrivalMidpoint: ExactRational.fromInt(100),
      fillAveragePrice: ExactRational.parse('100.12'),
    });

    expect(walk.status).toBe('AVAILABLE');
    expect(walk.levelsConsumed).toBe(2);
    expect(walk.depthExhausted).toBe(false);
    expect(walk.walkedQuantity).toBe('10');
    expect(walk.bookWalkVwapPrice).toBe('100.22');
    expect(walk.bookWalkImpactVsArrivalBps).toBe('22.00');
    expect(walk.actualVsBookWalkBps).toBe('-9.98');
  });

  it('flags depth exhaustion cleanly and respects causal snapshot timestamps', () => {
    const futureSnapshot: L2OrderBookSnapshot = {
      snapshotId: 'snap-future',
      venue: 'COINBASE_EXCHANGE',
      instrument: 'SOL-USD',
      eventTimeMs: T0 - 5,
      receiptTimeMs: T0 + 5,
      ingestionSeq: 2,
      bids: [{ price: '100.00', size: '100' }],
      asks: [{ price: '100.10', size: '100' }],
    };
    const shallowSnapshot: L2OrderBookSnapshot = {
      snapshotId: 'snap-shallow',
      venue: 'COINBASE_EXCHANGE',
      instrument: 'SOL-USD',
      eventTimeMs: T0 - 15,
      receiptTimeMs: T0 - 10,
      ingestionSeq: 1,
      bids: [{ price: '99.90', size: '3' }],
      asks: [{ price: '100.10', size: '3' }],
    };

    const res = evaluateOrderExecution({
      manifest: MANIFEST,
      order: {
        orderId: 'ord-l2-sell',
        venue: 'COINBASE_EXCHANGE',
        instrument: 'SOL-USD',
        side: 'SELL',
        submittedQuantity: '5',
        submissionTimeMs: T0,
        orderType: 'IOC',
      },
      fills: [],
      quotes: [
        {
          quoteId: 'q-1',
          venue: 'COINBASE_EXCHANGE',
          instrument: 'SOL-USD',
          bidPrice: '99.90',
          bidSize: '3',
          askPrice: '100.10',
          askSize: '3',
          eventTimeMs: T0 - 15,
          receiptTimeMs: T0 - 10,
          ingestionSeq: 1,
        },
      ],
      marketTrades: [],
      l2Snapshots: [futureSnapshot, shallowSnapshot],
    });

    expect(res.l2BookWalk.status).toBe('AVAILABLE');
    expect(res.l2BookWalk.snapshotId).toBe('snap-shallow');
    expect(res.l2BookWalk.depthExhausted).toBe(true);
    expect(res.l2BookWalk.walkedQuantity).toBe('3');
    expect(res.l2BookWalk.unfilledQuantity).toBe('2');
  });
});
