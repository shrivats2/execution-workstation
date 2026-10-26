import { describe, expect, it } from 'vitest';
import {
  ExactRational,
  evaluateOrderExecution,
  type DatasetManifest,
  type MarketQuote,
  type MarketTrade,
  type OrderFill,
  type ParentOrder,
} from '../src/index.js';

const BASE_MANIFEST: DatasetManifest = {
  schemaVersion: '1.0',
  datasetId: 'test-golden-v1',
  title: 'Test Golden Dataset',
  description: 'Unit test fixture',
  provenance: 'HAND_AUDITED_FIXTURE',
  source: 'Unit test suite',
  sourceLicense: 'MIT',
  session: '2026-11-30T10:00:00Z/unit-test',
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
  digest: {
    algorithm: 'SHA-256',
    value: '0'.repeat(64),
  },
};

const T0 = 1_764_496_800_000; // 2025-11-30T10:00:00.000Z

function makeQuote(overrides: Partial<MarketQuote> = {}): MarketQuote {
  return {
    quoteId: 'q-1',
    venue: 'SIM_APEX_SPOT',
    instrument: 'SOL-USDC',
    bidPrice: '99.90',
    bidSize: '10',
    askPrice: '100.10',
    askSize: '10',
    eventTimeMs: T0 - 12,
    receiptTimeMs: T0 - 10,
    ingestionSeq: 1,
    ...overrides,
  };
}

function makeOrder(overrides: Partial<ParentOrder> = {}): ParentOrder {
  return {
    orderId: 'ord-buy-1',
    venue: 'SIM_APEX_SPOT',
    instrument: 'SOL-USDC',
    side: 'BUY',
    submittedQuantity: '1',
    submissionTimeMs: T0,
    orderType: 'IOC',
    ...overrides,
  };
}

function makeFill(overrides: Partial<OrderFill> = {}): OrderFill {
  return {
    orderId: 'ord-buy-1',
    venueFillId: 'fill-1',
    instrument: 'SOL-USDC',
    side: 'BUY',
    quantity: '0.4',
    price: '100',
    feeAmount: '0.02',
    feeCurrency: 'USDC',
    eventTimeMs: T0 + 18,
    receiptTimeMs: T0 + 20,
    ingestionSeq: 10,
    liquidityRole: 'TAKER',
    ...overrides,
  };
}

function makeTrade(overrides: Partial<MarketTrade> = {}): MarketTrade {
  return {
    tradeId: 'trd-1',
    venue: 'SIM_APEX_SPOT',
    instrument: 'SOL-USDC',
    price: '100',
    quantity: '1',
    aggressorSide: 'BUY',
    eventTimeMs: T0 + 14,
    receiptTimeMs: T0 + 15,
    ingestionSeq: 5,
    ...overrides,
  };
}

describe('ExactRational', () => {
  it('handles exact decimals without binary floating-point drift', () => {
    const a = ExactRational.parse('0.1');
    const b = ExactRational.parse('0.2');
    expect(a.add(b).formatExactOrMaxScale()).toBe('0.3');
    expect(ExactRational.parse('100.60').formatFixed(2)).toBe('100.60');
  });

  it('rounds half away from zero consistently for positive and negative numbers', () => {
    expect(ExactRational.parse('1.005').formatFixed(2)).toBe('1.01');
    expect(ExactRational.parse('-1.005').formatFixed(2)).toBe('-1.01');
    expect(ExactRational.parse('1.0049').formatFixed(2)).toBe('1.00');
  });
});

describe('Golden acceptance cases (PDF page 8)', () => {
  it('verifies Golden Buy: 0.4 @ 100 and 0.6 @ 101, arrival 100, fee +0.05 -> 100.60, 60 bps, 5 bps, 65 bps', () => {
    const order = makeOrder({ orderId: 'golden-buy', side: 'BUY', submittedQuantity: '1' });
    const quotes = [makeQuote({ quoteId: 'q-arr', bidPrice: '99.95', askPrice: '100.05' })];
    const fills = [
      makeFill({
        orderId: 'golden-buy',
        venueFillId: 'f-1',
        quantity: '0.4',
        price: '100',
        feeAmount: '0.02',
        receiptTimeMs: T0 + 20,
        ingestionSeq: 2,
      }),
      makeFill({
        orderId: 'golden-buy',
        venueFillId: 'f-2',
        quantity: '0.6',
        price: '101',
        feeAmount: '0.03',
        receiptTimeMs: T0 + 40,
        ingestionSeq: 4,
      }),
    ];
    const trades = [
      makeTrade({ tradeId: 't-1', price: '100', quantity: '1', receiptTimeMs: T0 + 10 }),
      makeTrade({ tradeId: 't-2', price: '102', quantity: '3', receiptTimeMs: T0 + 35 }),
    ];

    const res = evaluateOrderExecution({
      manifest: BASE_MANIFEST,
      order,
      fills,
      quotes,
      marketTrades: trades,
    });

    expect(res.executionStatus).toBe('FILLED');
    expect(res.filledQuantity).toBe('1');
    expect(res.residualQuantity).toBe('0');
    expect(res.fillPercentage).toBe('100.00');
    expect(res.fillAveragePrice).toBe('100.60');
    expect(res.arrivalBenchmark.benchmarkPrice).toBe('100.00');
    expect(res.arrivalBenchmark.priceCostBps).toBe('60.00');
    expect(res.arrivalBenchmark.feeCostBps).toBe('5.00');
    expect(res.arrivalBenchmark.allInCostBps).toBe('65.00');

    // Market interval VWAP: (1*100 + 3*102) / 4 = 101.50
    expect(res.intervalVwapBenchmark.status).toBe('AVAILABLE');
    expect(res.intervalVwapBenchmark.benchmarkPrice).toBe('101.50');
    // 100.60 buy beats 101.50 interval VWAP -> negative price cost bps (-88.67 bps)
    expect(Number(res.intervalVwapBenchmark.priceCostBps)).toBeLessThan(0);
    expect(res.intervalVwapBenchmark.priceCostBps).toBe('-88.67');
  });

  it('verifies Golden Mirrored Sell: 0.4 @ 100 and 0.6 @ 99, arrival 100, rebate 0.02 -> 99.40, 60 bps, -2 bps, 58 bps', () => {
    const order = makeOrder({ orderId: 'golden-sell', side: 'SELL', submittedQuantity: '1' });
    const quotes = [makeQuote({ quoteId: 'q-arr', bidPrice: '99.95', askPrice: '100.05' })];
    const fills = [
      makeFill({
        orderId: 'golden-sell',
        venueFillId: 'fs-1',
        side: 'SELL',
        quantity: '0.4',
        price: '100',
        feeAmount: '-0.008',
        receiptTimeMs: T0 + 20,
        ingestionSeq: 2,
      }),
      makeFill({
        orderId: 'golden-sell',
        venueFillId: 'fs-2',
        side: 'SELL',
        quantity: '0.6',
        price: '99',
        feeAmount: '-0.012',
        receiptTimeMs: T0 + 40,
        ingestionSeq: 3,
      }),
    ];

    const res = evaluateOrderExecution({
      manifest: BASE_MANIFEST,
      order,
      fills,
      quotes,
      marketTrades: [],
    });

    expect(res.fillAveragePrice).toBe('99.40');
    expect(res.arrivalBenchmark.priceCostBps).toBe('60.00');
    expect(res.arrivalBenchmark.feeCostBps).toBe('-2.00');
    expect(res.arrivalBenchmark.allInCostBps).toBe('58.00');
  });

  it('verifies partial execution: requested 2, filled 1 -> 50% filled, benchmark uses executed Q = 1', () => {
    const order = makeOrder({ orderId: 'partial-buy', side: 'BUY', submittedQuantity: '2' });
    const quotes = [makeQuote({ bidPrice: '99.90', askPrice: '100.10' })];
    const fills = [
      makeFill({
        orderId: 'partial-buy',
        venueFillId: 'fp-1',
        quantity: '0.4',
        price: '100',
        feeAmount: '0.02',
        receiptTimeMs: T0 + 10,
      }),
      makeFill({
        orderId: 'partial-buy',
        venueFillId: 'fp-2',
        quantity: '0.6',
        price: '101',
        feeAmount: '0.03',
        receiptTimeMs: T0 + 20,
      }),
    ];

    const res = evaluateOrderExecution({
      manifest: BASE_MANIFEST,
      order,
      fills,
      quotes,
      marketTrades: [],
    });

    expect(res.executionStatus).toBe('PARTIAL');
    expect(res.submittedQuantity).toBe('2');
    expect(res.filledQuantity).toBe('1');
    expect(res.residualQuantity).toBe('1');
    expect(res.fillRatio).toBe('0.5000');
    expect(res.fillPercentage).toBe('50.00');
    expect(res.arrivalBenchmark.priceCostBps).toBe('60.00');
    expect(res.arrivalBenchmark.feeCostBps).toBe('5.00');
    expect(res.arrivalBenchmark.allInCostBps).toBe('65.00');
  });
});

describe('Causality, tie-breaking, and degraded input states', () => {
  it('never leaks a late-arriving quote with an earlier exchange timestamp into arrival', () => {
    const order = makeOrder({ submissionTimeMs: T0 });
    const quotes = [
      makeQuote({
        quoteId: 'q-observed',
        bidPrice: '99.90',
        askPrice: '100.10',
        eventTimeMs: T0 - 50,
        receiptTimeMs: T0 - 10,
        ingestionSeq: 1,
      }),
      // Arrived AFTER submission (receiptTimeMs > T0), even though exchange eventTimeMs is earlier!
      makeQuote({
        quoteId: 'q-late-leak',
        bidPrice: '104.90',
        askPrice: '105.10',
        eventTimeMs: T0 - 5,
        receiptTimeMs: T0 + 5,
        ingestionSeq: 2,
      }),
    ];
    const fills = [makeFill({ quantity: '1', price: '100', feeAmount: '0', receiptTimeMs: T0 + 10 })];

    const res = evaluateOrderExecution({
      manifest: BASE_MANIFEST,
      order,
      fills,
      quotes,
      marketTrades: [],
    });

    expect(res.arrivalQuote?.quoteId).toBe('q-observed');
    expect(res.arrivalBenchmark.benchmarkPrice).toBe('100.00');
    expect(res.excludedLateQuotes).toHaveLength(1);
    expect(res.excludedLateQuotes[0]?.quote.quoteId).toBe('q-late-leak');
    expect(res.excludedLateQuotes[0]?.reason).toBe('ARRIVED_AFTER_SUBMISSION');
  });

  it('breaks equal receipt timestamps deterministically using ingestionSeq ascending', () => {
    const order = makeOrder({ submissionTimeMs: T0 });
    // Deliberately reversed order in input array
    const quotes = [
      makeQuote({
        quoteId: 'q-seq-20',
        bidPrice: '101.90',
        askPrice: '102.10',
        eventTimeMs: T0 - 1,
        receiptTimeMs: T0,
        ingestionSeq: 20,
      }),
      makeQuote({
        quoteId: 'q-seq-10',
        bidPrice: '99.90',
        askPrice: '100.10',
        eventTimeMs: T0 - 2,
        receiptTimeMs: T0,
        ingestionSeq: 10,
      }),
    ];
    const fills = [makeFill({ quantity: '1', price: '102', feeAmount: '0', receiptTimeMs: T0 + 10 })];

    const res = evaluateOrderExecution({
      manifest: BASE_MANIFEST,
      order,
      fills,
      quotes,
      marketTrades: [],
    });

    expect(res.arrivalQuote?.quoteId).toBe('q-seq-20');
    expect(res.arrivalBenchmark.benchmarkPrice).toBe('102.00');
    expect(res.arrivalBenchmark.priceCostBps).toBe('0.00');
  });

  it('enforces exact freshness boundary on either side of maxQuoteAgeMs', () => {
    const order = makeOrder({ submissionTimeMs: T0 });
    const fill = [makeFill({ quantity: '1', price: '101', feeAmount: '0', receiptTimeMs: T0 + 10 })];

    // Exact threshold: age = 5000ms -> valid
    const freshRes = evaluateOrderExecution({
      manifest: BASE_MANIFEST,
      order,
      fills: fill,
      quotes: [makeQuote({ quoteId: 'q-edge', receiptTimeMs: T0 - 5000 })],
      marketTrades: [],
    });
    expect(freshRes.arrivalQuote?.quoteAgeMs).toBe(5000);
    expect(freshRes.arrivalQuote?.isStale).toBe(false);
    expect(freshRes.arrivalBenchmark.status).toBe('AVAILABLE');
    expect(freshRes.arrivalBenchmark.priceCostBps).toBe('100.00');

    // One millisecond past threshold: age = 5001ms -> STALE_BENCHMARK_QUOTE
    const staleRes = evaluateOrderExecution({
      manifest: BASE_MANIFEST,
      order,
      fills: fill,
      quotes: [makeQuote({ quoteId: 'q-stale', receiptTimeMs: T0 - 5001 })],
      marketTrades: [],
    });
    expect(staleRes.arrivalQuote?.quoteAgeMs).toBe(5001);
    expect(staleRes.arrivalQuote?.isStale).toBe(true);
    expect(staleRes.arrivalBenchmark.status).toBe('UNAVAILABLE');
    expect(staleRes.arrivalBenchmark.priceCostBps).toBeNull();
    expect(staleRes.missingReasons.map((r) => r.code)).toContain('STALE_BENCHMARK_QUOTE');
  });

  it('handles zero fills, missing quote, and no interval prints with typed reasons', () => {
    const order = makeOrder({ orderId: 'ord-zero' });
    const zeroFillsRes = evaluateOrderExecution({
      manifest: BASE_MANIFEST,
      order,
      fills: [],
      quotes: [],
      marketTrades: [makeTrade({ receiptTimeMs: T0 + 10 })],
    });
    expect(zeroFillsRes.executionStatus).toBe('UNFILLED');
    expect(zeroFillsRes.fillAveragePrice).toBeNull();
    expect(zeroFillsRes.missingReasons.map((r) => r.code)).toEqual([
      'MISSING_BENCHMARK_QUOTE',
      'ZERO_FILLS',
    ]);

    const noPrintsRes = evaluateOrderExecution({
      manifest: BASE_MANIFEST,
      order,
      fills: [makeFill({ orderId: 'ord-zero', quantity: '1', price: '100', feeAmount: '0', receiptTimeMs: T0 + 10 })],
      quotes: [makeQuote()],
      marketTrades: [
        makeTrade({ tradeId: 't-before', receiptTimeMs: T0 - 1 }),
        makeTrade({ tradeId: 't-after', receiptTimeMs: T0 + 11 }),
      ],
    });
    expect(noPrintsRes.arrivalBenchmark.status).toBe('AVAILABLE');
    expect(noPrintsRes.intervalVwapBenchmark.status).toBe('UNAVAILABLE');
    expect(noPrintsRes.missingReasons.map((r) => r.code)).toContain('NO_ELIGIBLE_INTERVAL_PRINTS');
  });

  it('deduplicates identical repeated fill and flags conflicting duplicate fill ID', () => {
    const order = makeOrder({ orderId: 'ord-dup' });
    const q = [makeQuote()];
    const f1 = makeFill({ orderId: 'ord-dup', venueFillId: 'dup-id', quantity: '1', price: '101', feeAmount: '0.05' });

    const dedupRes = evaluateOrderExecution({
      manifest: BASE_MANIFEST,
      order,
      fills: [f1, { ...f1 }],
      quotes: q,
      marketTrades: [],
    });
    expect(dedupRes.executionStatus).toBe('FILLED');
    expect(dedupRes.duplicateFillsIgnored).toBe(1);
    expect(dedupRes.filledQuantity).toBe('1');
    expect(dedupRes.arrivalBenchmark.allInCostBps).toBe('105.00');

    const conflictRes = evaluateOrderExecution({
      manifest: BASE_MANIFEST,
      order,
      fills: [f1, { ...f1, price: '102' }],
      quotes: q,
      marketTrades: [],
    });
    expect(conflictRes.executionStatus).toBe('CONFLICT');
    expect(conflictRes.conflictingFills).toHaveLength(1);
    expect(conflictRes.conflictingFills[0]?.differingFields).toEqual(['price']);
    expect(conflictRes.arrivalBenchmark.status).toBe('UNAVAILABLE');
    expect(conflictRes.missingReasons.map((r) => r.code)).toContain('CONFLICTING_DUPLICATE_ID');
  });

  it('shows price cost and marks all-in cost unavailable for unsupported fee currency', () => {
    const order = makeOrder({ orderId: 'ord-fx' });
    const res = evaluateOrderExecution({
      manifest: BASE_MANIFEST,
      order,
      fills: [
        makeFill({
          orderId: 'ord-fx',
          quantity: '1',
          price: '100.60',
          feeAmount: '0.0005',
          feeCurrency: 'SOL',
        }),
      ],
      quotes: [makeQuote()],
      marketTrades: [],
    });
    expect(res.arrivalBenchmark.status).toBe('AVAILABLE');
    expect(res.arrivalBenchmark.priceCostBps).toBe('60.00');
    expect(res.arrivalBenchmark.feeStatus).toBe('UNAVAILABLE');
    expect(res.arrivalBenchmark.feeCostBps).toBeNull();
    expect(res.arrivalBenchmark.allInCostBps).toBeNull();
    expect(res.missingReasons.map((r) => r.code)).toContain('UNSUPPORTED_FEE_CURRENCY');
  });
});

/**
 * Independent reference oracle using 64-bit integer scaled arithmetic (scale = 1e6) +
 * seeded deterministic property tests (permutation invariance, sign symmetry, non-leakage).
 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('Seeded property tests & independent arithmetic oracle', () => {
  it('matches an independent BigInt fixed-scale oracle across 50 seeded executions and input shuffles', () => {
    const rng = mulberry32(20261130);

    for (let trial = 0; trial < 50; trial += 1) {
      const side = rng() > 0.5 ? 'BUY' : 'SELL';
      const arrivalMidInt = 50_00 + Math.floor(rng() * 20_000); // cents: 50.00 .. 250.00
      const bidCents = arrivalMidInt - 5;
      const askCents = arrivalMidInt + 5;

      const qObserved: MarketQuote = {
        quoteId: `q-${trial}-obs`,
        venue: 'SIM_APEX_SPOT',
        instrument: 'SOL-USDC',
        bidPrice: (bidCents / 100).toFixed(2),
        bidSize: '10',
        askPrice: (askCents / 100).toFixed(2),
        askSize: '10',
        eventTimeMs: T0 - 25,
        receiptTimeMs: T0 - 20,
        ingestionSeq: 1,
      };
      const qLateLeak: MarketQuote = {
        quoteId: `q-${trial}-leak`,
        venue: 'SIM_APEX_SPOT',
        instrument: 'SOL-USDC',
        bidPrice: ((bidCents + 500) / 100).toFixed(2),
        bidSize: '10',
        askPrice: ((askCents + 500) / 100).toFixed(2),
        askSize: '10',
        eventTimeMs: T0 - 5,
        receiptTimeMs: T0 + 1,
        ingestionSeq: 2,
      };

      const fillCount = 1 + Math.floor(rng() * 4);
      const fills: OrderFill[] = [];
      let sumQtyScaled = 0n; // scale 1e4
      let sumNotionalScaled = 0n; // scale 1e6 (qty 1e4 * price 1e2)
      let sumFeeScaled = 0n; // scale 1e4

      for (let i = 0; i < fillCount; i += 1) {
        const qtyTenThousandths = BigInt(1000 + Math.floor(rng() * 9000));
        const priceCents = BigInt(arrivalMidInt + Math.floor((rng() - 0.5) * 400));
        const feeTenThousandths = BigInt(Math.floor((rng() - 0.3) * 1000));
        sumQtyScaled += qtyTenThousandths;
        sumNotionalScaled += qtyTenThousandths * priceCents;
        sumFeeScaled += feeTenThousandths;

        fills.push({
          orderId: `ord-${trial}`,
          venueFillId: `f-${trial}-${i}`,
          instrument: 'SOL-USDC',
          side,
          quantity: (Number(qtyTenThousandths) / 10000).toFixed(4),
          price: (Number(priceCents) / 100).toFixed(2),
          feeAmount: (Number(feeTenThousandths) / 10000).toFixed(4),
          feeCurrency: 'USDC',
          eventTimeMs: T0 + (i + 1) * 10 - 2,
          receiptTimeMs: T0 + (i + 1) * 10,
          ingestionSeq: 10 + i,
        });
      }

      const submittedQty = ((Number(sumQtyScaled) + Math.floor(rng() * 5000)) / 10000).toFixed(4);
      const order: ParentOrder = {
        orderId: `ord-${trial}`,
        venue: 'SIM_APEX_SPOT',
        instrument: 'SOL-USDC',
        side,
        submittedQuantity: submittedQty,
        submissionTimeMs: T0,
        orderType: 'LIMIT',
      };

      // Shuffle order of quotes and fills to test permutation invariance
      const shuffledQuotes = rng() > 0.5 ? [qLateLeak, qObserved] : [qObserved, qLateLeak];
      const shuffledFills = fills.slice().sort(() => rng() - 0.5);

      const res = evaluateOrderExecution({
        manifest: BASE_MANIFEST,
        order,
        fills: shuffledFills,
        quotes: shuffledQuotes,
        marketTrades: [],
      });

      // Independent oracle check:
      // F = sumNotionalScaled / (sumQtyScaled * 100)
      // A = arrivalMidInt / 100
      // priceCostBps = 10000 * s * (sumNotionalScaled - sumQtyScaled * arrivalMidInt) / (sumQtyScaled * arrivalMidInt)
      // feeCostBps = 10000 * (sumFeeScaled / 10000) / ((sumQtyScaled / 10000) * (arrivalMidInt / 100))
      //            = 10000 * 100 * sumFeeScaled / (sumQtyScaled * arrivalMidInt)
      const s = side === 'BUY' ? 1n : -1n;
      const arrivalCents = BigInt(arrivalMidInt);
      const denom = sumQtyScaled * arrivalCents;
      const oraclePriceBps = ExactRational.fromFraction(
        10_000n * s * (sumNotionalScaled - denom),
        denom,
      );
      const oracleFeeBps = ExactRational.fromFraction(1_000_000n * sumFeeScaled, denom);
      const oracleAllInBps = oraclePriceBps.add(oracleFeeBps);

      expect(res.arrivalBenchmark.priceCostBps).toBe(oraclePriceBps.formatFixed(2));
      expect(res.arrivalBenchmark.feeCostBps).toBe(oracleFeeBps.formatFixed(2));
      expect(res.arrivalBenchmark.allInCostBps).toBe(oracleAllInBps.formatFixed(2));
    }
  });
});
