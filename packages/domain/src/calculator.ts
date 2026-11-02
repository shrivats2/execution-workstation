import { evaluateL2BookWalk } from './bookwalk.js';
import { ExactRational } from './decimal.js';
import type {
  BenchmarkOutcome,
  DatasetManifest,
  EvaluatedFill,
  ExcludedLateQuote,
  ExecutionStatus,
  FillConflictRecord,
  L2OrderBookSnapshot,
  MarketQuote,
  MarketTrade,
  MissingReasonCode,
  OrderExecutionAnalysis,
  OrderFill,
  OrderSide,
  ParentOrder,
  PrevailingQuoteSnapshot,
  TypedReason,
} from './types.js';

const TWO = ExactRational.fromInt(2);
const HUNDRED = ExactRational.fromInt(100);
const TEN_THOUSAND = ExactRational.TEN_THOUSAND;

function signedSide(side: OrderSide): ExactRational {
  return side === 'BUY' ? ExactRational.ONE : ExactRational.fromInt(-1);
}

function compareObservationOrder(
  a: { receiptTimeMs: number; ingestionSeq: number },
  b: { receiptTimeMs: number; ingestionSeq: number },
  aId: string,
  bId: string,
): number {
  if (a.receiptTimeMs !== b.receiptTimeMs) {
    return a.receiptTimeMs - b.receiptTimeMs;
  }
  if (a.ingestionSeq !== b.ingestionSeq) {
    return a.ingestionSeq - b.ingestionSeq;
  }
  return aId.localeCompare(bId);
}

function isValidQuotePrices(quote: MarketQuote): {
  valid: boolean;
  bid?: ExactRational;
  ask?: ExactRational;
  midpoint?: ExactRational;
  spreadBps?: ExactRational;
} {
  try {
    const bid = ExactRational.parse(quote.bidPrice);
    const ask = ExactRational.parse(quote.askPrice);
    const bidSize = ExactRational.parse(quote.bidSize);
    const askSize = ExactRational.parse(quote.askSize);
    if (!bid.isPositive() || !ask.isPositive() || bidSize.isNegative() || askSize.isNegative()) {
      return { valid: false };
    }
    if (bid.cmp(ask) > 0) {
      return { valid: false };
    }
    const midpoint = bid.add(ask).div(TWO);
    const spreadBps = TEN_THOUSAND.mul(ask.sub(bid)).div(midpoint);
    return { valid: true, bid, ask, midpoint, spreadBps };
  } catch {
    return { valid: false };
  }
}

interface ParsedQuote {
  readonly raw: MarketQuote;
  readonly bid: ExactRational;
  readonly ask: ExactRational;
  readonly midpoint: ExactRational;
  readonly spreadBps: ExactRational;
}

function findLastQuoteObservedBy(
  sortedValidQuotes: readonly ParsedQuote[],
  cutoffMs: number,
  maxQuoteAgeMs: number,
): PrevailingQuoteSnapshot | null {
  let lo = 0;
  let hi = sortedValidQuotes.length - 1;
  let bestIdx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const candidate = sortedValidQuotes[mid];
    if (!candidate) break;
    if (candidate.raw.receiptTimeMs <= cutoffMs) {
      bestIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (bestIdx < 0) return null;
  const chosen = sortedValidQuotes[bestIdx];
  if (!chosen) return null;
  const ageMs = cutoffMs - chosen.raw.receiptTimeMs;
  return {
    quoteId: chosen.raw.quoteId,
    bidPrice: chosen.bid.formatFixed(2),
    askPrice: chosen.ask.formatFixed(2),
    midpoint: chosen.midpoint.formatExactOrMaxScale(8),
    spreadBps: chosen.spreadBps.formatFixed(2),
    eventTimeMs: chosen.raw.eventTimeMs,
    receiptTimeMs: chosen.raw.receiptTimeMs,
    ingestionSeq: chosen.raw.ingestionSeq,
    quoteAgeMs: ageMs,
    isStale: ageMs > maxQuoteAgeMs,
  };
}

function diffFillFields(a: OrderFill, b: OrderFill): string[] {
  const fields: string[] = [];
  if (a.instrument !== b.instrument) fields.push('instrument');
  if (a.side !== b.side) fields.push('side');
  if (!ExactRational.parse(a.quantity).equals(ExactRational.parse(b.quantity))) {
    fields.push('quantity');
  }
  if (!ExactRational.parse(a.price).equals(ExactRational.parse(b.price))) {
    fields.push('price');
  }
  if (!ExactRational.parse(a.feeAmount).equals(ExactRational.parse(b.feeAmount))) {
    fields.push('feeAmount');
  }
  if (a.feeCurrency !== b.feeCurrency) fields.push('feeCurrency');
  if (a.eventTimeMs !== b.eventTimeMs) fields.push('eventTimeMs');
  if (a.receiptTimeMs !== b.receiptTimeMs) fields.push('receiptTimeMs');
  return fields;
}

function computeBenchmarkOutcome(params: {
  benchmarkKind: 'ARRIVAL_MIDPOINT' | 'INTERVAL_VWAP';
  benchmarkPrice: ExactRational | null;
  fillAvg: ExactRational | null;
  totalQty: ExactRational;
  multiplier: ExactRational;
  side: OrderSide;
  totalSignedFee: ExactRational | null;
  feeSupported: boolean;
  reasonCodes: MissingReasonCode[];
}): BenchmarkOutcome {
  const {
    benchmarkKind,
    benchmarkPrice,
    fillAvg,
    totalQty,
    multiplier,
    side,
    totalSignedFee,
    feeSupported,
    reasonCodes,
  } = params;

  if (
    benchmarkPrice === null ||
    fillAvg === null ||
    !totalQty.isPositive() ||
    !benchmarkPrice.isPositive()
  ) {
    return {
      status: 'UNAVAILABLE',
      benchmarkKind,
      benchmarkPrice: benchmarkPrice ? benchmarkPrice.formatFixed(2) : null,
      benchmarkPriceExact: benchmarkPrice ? benchmarkPrice.formatExactOrMaxScale(8) : null,
      priceCostBps: null,
      priceCostBpsExact: null,
      feeCostBps: null,
      feeCostBpsExact: null,
      allInCostBps: null,
      allInCostBpsExact: null,
      feeStatus: feeSupported ? 'AVAILABLE' : 'UNAVAILABLE',
      reasonCodes,
    };
  }

  const s = signedSide(side);
  const priceCost = TEN_THOUSAND.mul(s).mul(fillAvg.sub(benchmarkPrice)).div(benchmarkPrice);

  if (!feeSupported || totalSignedFee === null) {
    return {
      status: 'AVAILABLE',
      benchmarkKind,
      benchmarkPrice: benchmarkPrice.formatFixed(2),
      benchmarkPriceExact: benchmarkPrice.formatExactOrMaxScale(8),
      priceCostBps: priceCost.formatFixed(2),
      priceCostBpsExact: priceCost.formatExactOrMaxScale(8),
      feeCostBps: null,
      feeCostBpsExact: null,
      allInCostBps: null,
      allInCostBpsExact: null,
      feeStatus: 'UNAVAILABLE',
      reasonCodes,
    };
  }

  const benchmarkNotional = totalQty.mul(benchmarkPrice).mul(multiplier);
  const feeCost = TEN_THOUSAND.mul(totalSignedFee).div(benchmarkNotional);
  const allIn = priceCost.add(feeCost);

  return {
    status: 'AVAILABLE',
    benchmarkKind,
    benchmarkPrice: benchmarkPrice.formatFixed(2),
    benchmarkPriceExact: benchmarkPrice.formatExactOrMaxScale(8),
    priceCostBps: priceCost.formatFixed(2),
    priceCostBpsExact: priceCost.formatExactOrMaxScale(8),
    feeCostBps: feeCost.formatFixed(2),
    feeCostBpsExact: feeCost.formatExactOrMaxScale(8),
    allInCostBps: allIn.formatFixed(2),
    allInCostBpsExact: allIn.formatExactOrMaxScale(8),
    feeStatus: 'AVAILABLE',
    reasonCodes,
  };
}

/**
 * Pure deterministic execution-quality evaluator.
 * Reads no wall clock, performs no I/O, and derives all values strictly from exact decimal inputs
 * and causal receipt-time observation order.
 */
export function evaluateOrderExecution(params: {
  manifest: DatasetManifest;
  order: ParentOrder;
  fills: readonly OrderFill[];
  quotes: readonly MarketQuote[];
  marketTrades: readonly MarketTrade[];
  l2Snapshots?: readonly L2OrderBookSnapshot[];
}): OrderExecutionAnalysis {
  const { manifest, order, fills, quotes, marketTrades, l2Snapshots = [] } = params;
  const multiplier = ExactRational.parse(manifest.instrument.multiplier);
  const submittedQty = ExactRational.parse(order.submittedQuantity);
  const quoteCurrency = manifest.instrument.quoteCurrency;
  const missingReasons: TypedReason[] = [];
  const auditNotices: string[] = [];

  // 1. Validate, partition, and sort quotes strictly by (receiptTimeMs, ingestionSeq, quoteId)
  const sortedRawQuotes = quotes
    .filter((q) => q.venue === order.venue && q.instrument === order.instrument)
    .slice()
    .sort((a, b) => compareObservationOrder(a, b, a.quoteId, b.quoteId));

  const validQuotes: ParsedQuote[] = [];
  const excludedLateQuotes: ExcludedLateQuote[] = [];
  let invalidQuotesSkipped = 0;
  let observedBeforeSubmitCount = 0;

  for (const q of sortedRawQuotes) {
    if (q.receiptTimeMs <= order.submissionTimeMs) {
      observedBeforeSubmitCount += 1;
    }
    const parsed = isValidQuotePrices(q);
    if (!parsed.valid || !parsed.bid || !parsed.ask || !parsed.midpoint || !parsed.spreadBps) {
      invalidQuotesSkipped += 1;
      continue;
    }
    if (q.receiptTimeMs > order.submissionTimeMs && q.eventTimeMs <= order.submissionTimeMs) {
      excludedLateQuotes.push({
        quote: q,
        midpoint: parsed.midpoint.formatExactOrMaxScale(8),
        reason: 'ARRIVED_AFTER_SUBMISSION',
        eventTimeDeltaMs: q.eventTimeMs - order.submissionTimeMs,
        receiptTimeDeltaMs: q.receiptTimeMs - order.submissionTimeMs,
      });
    }
    validQuotes.push({
      raw: q,
      bid: parsed.bid,
      ask: parsed.ask,
      midpoint: parsed.midpoint,
      spreadBps: parsed.spreadBps,
    });
  }

  if (invalidQuotesSkipped > 0) {
    auditNotices.push(
      `Skipped ${invalidQuotesSkipped} invalid or crossed quote(s) during validation.`,
    );
  }
  if (excludedLateQuotes.length > 0) {
    auditNotices.push(
      `Excluded ${excludedLateQuotes.length} quote(s) with exchange eventTime <= submissionTime that arrived after submission (receiptTime > submissionTime).`,
    );
  }

  const arrivalQuote = findLastQuoteObservedBy(
    validQuotes,
    order.submissionTimeMs,
    manifest.maxQuoteAgeMs,
  );

  const arrivalReasonCodes: MissingReasonCode[] = [];
  let arrivalMidRational: ExactRational | null = null;

  if (arrivalQuote === null) {
    const code: MissingReasonCode =
      observedBeforeSubmitCount > 0 ? 'INVALID_BENCHMARK_QUOTE' : 'MISSING_BENCHMARK_QUOTE';
    arrivalReasonCodes.push(code);
    missingReasons.push({
      code,
      severity: 'ERROR',
      message:
        code === 'INVALID_BENCHMARK_QUOTE'
          ? 'No valid uncrossed quote was observed on or before order submission.'
          : 'No quote was observed on or before order submission.',
      details: {
        submissionTimeMs: order.submissionTimeMs,
        observedBeforeSubmitCount,
      },
    });
  } else if (arrivalQuote.isStale) {
    arrivalReasonCodes.push('STALE_BENCHMARK_QUOTE');
    missingReasons.push({
      code: 'STALE_BENCHMARK_QUOTE',
      severity: 'ERROR',
      message: `Arrival quote ${arrivalQuote.quoteId} is ${arrivalQuote.quoteAgeMs} ms old, exceeding threshold ${manifest.maxQuoteAgeMs} ms.`,
      details: {
        quoteId: arrivalQuote.quoteId,
        quoteAgeMs: arrivalQuote.quoteAgeMs,
        maxQuoteAgeMs: manifest.maxQuoteAgeMs,
      },
    });
  } else {
    arrivalMidRational = ExactRational.parse(arrivalQuote.midpoint);
  }

  // 2. Link, deduplicate, and conflict-check fills for this order
  const orderFills = fills
    .filter((f) => f.orderId === order.orderId)
    .slice()
    .sort((a, b) => compareObservationOrder(a, b, a.venueFillId, b.venueFillId));

  const fillById = new Map<string, OrderFill>();
  const dedupedFills: OrderFill[] = [];
  const conflictingFills: FillConflictRecord[] = [];
  let duplicateFillsIgnored = 0;

  for (const f of orderFills) {
    if (f.instrument !== order.instrument || f.side !== order.side) {
      missingReasons.push({
        code: 'FILL_ORDER_MISMATCH',
        severity: 'ERROR',
        message: `Fill ${f.venueFillId} (${f.instrument} ${f.side}) does not match parent order (${order.instrument} ${order.side}).`,
        details: { venueFillId: f.venueFillId },
      });
    }
    if (f.receiptTimeMs < order.submissionTimeMs) {
      missingReasons.push({
        code: 'FILL_BEFORE_SUBMISSION',
        severity: 'ERROR',
        message: `Fill ${f.venueFillId} has receiptTimeMs (${f.receiptTimeMs}) earlier than submissionTimeMs (${order.submissionTimeMs}).`,
        details: { venueFillId: f.venueFillId },
      });
    }

    const existing = fillById.get(f.venueFillId);
    if (!existing) {
      fillById.set(f.venueFillId, f);
      dedupedFills.push(f);
      continue;
    }

    const differingFields = diffFillFields(existing, f);
    if (differingFields.length === 0) {
      duplicateFillsIgnored += 1;
    } else {
      conflictingFills.push({
        venueFillId: f.venueFillId,
        existing,
        conflicting: f,
        differingFields,
      });
    }
  }

  if (duplicateFillsIgnored > 0) {
    auditNotices.push(
      `Deduplicated ${duplicateFillsIgnored} identical repeated fill record(s) by venueFillId.`,
    );
  }

  if (conflictingFills.length > 0) {
    missingReasons.push({
      code: 'CONFLICTING_DUPLICATE_ID',
      severity: 'ERROR',
      message: `Detected ${conflictingFills.length} conflicting duplicate fill ID(s): ${conflictingFills.map((c) => c.venueFillId).join(', ')}. Execution metrics cannot be trusted until resolved.`,
      details: {
        conflictCount: conflictingFills.length,
        venueFillIds: conflictingFills.map((c) => c.venueFillId).join(','),
      },
    });
  }

  const hasFatalFillConflict =
    conflictingFills.length > 0 ||
    missingReasons.some(
      (r) => r.code === 'FILL_ORDER_MISMATCH' || r.code === 'FILL_BEFORE_SUBMISSION',
    );

  // 3. Evaluate fill quantities, fill-weighted average, fees, and prevailing quotes
  let totalFilledQty = ExactRational.ZERO;
  let totalFillNotional = ExactRational.ZERO;
  let totalSignedFee = ExactRational.ZERO;
  let feeSupported = true;
  const unsupportedCurrencies = new Set<string>();
  let lastFillTimeMs: number | null = null;

  const evaluatedFills: EvaluatedFill[] = [];

  if (!hasFatalFillConflict) {
    for (const f of dedupedFills) {
      const qty = ExactRational.parse(f.quantity);
      const price = ExactRational.parse(f.price);
      const fee = ExactRational.parse(f.feeAmount);
      const notional = qty.mul(price).mul(multiplier);

      totalFilledQty = totalFilledQty.add(qty);
      totalFillNotional = totalFillNotional.add(notional);

      if (f.feeCurrency !== quoteCurrency) {
        feeSupported = false;
        unsupportedCurrencies.add(f.feeCurrency);
      } else {
        totalSignedFee = totalSignedFee.add(fee);
      }

      if (lastFillTimeMs === null || f.receiptTimeMs > lastFillTimeMs) {
        lastFillTimeMs = f.receiptTimeMs;
      }

      const prevQuote = findLastQuoteObservedBy(
        validQuotes,
        f.receiptTimeMs,
        manifest.maxQuoteAgeMs,
      );

      const s = signedSide(order.side);
      const slippageVsArrival =
        arrivalMidRational !== null
          ? TEN_THOUSAND.mul(s)
              .mul(price.sub(arrivalMidRational))
              .div(arrivalMidRational)
              .formatFixed(2)
          : null;

      let slippageVsPrevailing: string | null = null;
      if (prevQuote !== null && !prevQuote.isStale) {
        const prevMid = ExactRational.parse(prevQuote.midpoint);
        slippageVsPrevailing = TEN_THOUSAND.mul(s)
          .mul(price.sub(prevMid))
          .div(prevMid)
          .formatFixed(2);
      }

      evaluatedFills.push({
        venueFillId: f.venueFillId,
        orderId: f.orderId,
        instrument: f.instrument,
        side: f.side,
        quantity: qty.formatExactOrMaxScale(8),
        price: price.formatFixed(2),
        notionalQuote: notional.formatFixed(2),
        feeAmount: fee.formatExactOrMaxScale(8),
        feeCurrency: f.feeCurrency,
        eventTimeMs: f.eventTimeMs,
        receiptTimeMs: f.receiptTimeMs,
        ingestionSeq: f.ingestionSeq,
        liquidityRole: f.liquidityRole ?? 'UNKNOWN',
        prevailingQuote: prevQuote,
        slippageVsArrivalBps: slippageVsArrival,
        slippageVsPrevailingMidBps: slippageVsPrevailing,
      });
    }
  }

  if (!feeSupported) {
    missingReasons.push({
      code: 'UNSUPPORTED_FEE_CURRENCY',
      severity: 'WARNING',
      message: `Fee currency ${Array.from(unsupportedCurrencies).join(', ')} cannot be converted to ${quoteCurrency} without a declared FX schedule; showing price cost while marking all-in cost unavailable.`,
      details: {
        quoteCurrency,
        unsupportedCurrencies: Array.from(unsupportedCurrencies).join(','),
      },
    });
  }

  if (!hasFatalFillConflict && totalFilledQty.isZero()) {
    missingReasons.push({
      code: 'ZERO_FILLS',
      severity: 'INFO',
      message: 'Order has zero executed fills; fill price, arrival cost, and interval VWAP window are unavailable.',
    });
  }

  const residualQty = submittedQty.sub(totalFilledQty);
  const fillRatio = totalFilledQty.div(submittedQty);
  const fillPercentage = fillRatio.mul(HUNDRED);

  let executionStatus: ExecutionStatus;
  if (hasFatalFillConflict) {
    executionStatus = 'CONFLICT';
  } else if (totalFilledQty.isZero()) {
    executionStatus = 'UNFILLED';
  } else {
    const cmp = totalFilledQty.cmp(submittedQty);
    if (cmp < 0) executionStatus = 'PARTIAL';
    else if (cmp === 0) executionStatus = 'FILLED';
    else {
      executionStatus = 'OVERFILLED';
      auditNotices.push(
        `Executed quantity (${totalFilledQty.formatExactOrMaxScale(8)}) exceeds submitted quantity (${submittedQty.formatExactOrMaxScale(8)}).`,
      );
    }
  }

  const fillAvgRational =
    !hasFatalFillConflict && totalFilledQty.isPositive()
      ? totalFillNotional.div(totalFilledQty.mul(multiplier))
      : null;

  // 4. Interval VWAP over [submissionTimeMs, lastFillTimeMs] inclusive
  const eligibleIntervalPrints: MarketTrade[] = [];
  let intervalVolume = ExactRational.ZERO;
  let intervalNotional = ExactRational.ZERO;

  if (!hasFatalFillConflict && lastFillTimeMs !== null) {
    const sortedTrades = marketTrades
      .filter((t) => t.venue === order.venue && t.instrument === order.instrument)
      .slice()
      .sort((a, b) => compareObservationOrder(a, b, a.tradeId, b.tradeId));

    for (const t of sortedTrades) {
      if (t.receiptTimeMs < order.submissionTimeMs || t.receiptTimeMs > lastFillTimeMs) {
        continue;
      }
      const qty = ExactRational.parse(t.quantity);
      const price = ExactRational.parse(t.price);
      if (!qty.isPositive() || !price.isPositive()) {
        continue;
      }
      eligibleIntervalPrints.push(t);
      intervalVolume = intervalVolume.add(qty);
      intervalNotional = intervalNotional.add(qty.mul(price));
    }
  }

  const intervalReasonCodes: MissingReasonCode[] = [];
  let intervalVwapRational: ExactRational | null = null;
  if (hasFatalFillConflict) {
    intervalReasonCodes.push('CONFLICTING_DUPLICATE_ID');
  } else if (totalFilledQty.isZero() || lastFillTimeMs === null) {
    intervalReasonCodes.push('ZERO_FILLS');
  } else if (intervalVolume.isZero()) {
    intervalReasonCodes.push('NO_ELIGIBLE_INTERVAL_PRINTS');
    missingReasons.push({
      code: 'NO_ELIGIBLE_INTERVAL_PRINTS',
      severity: 'WARNING',
      message: `No eligible market prints observed within execution window [${order.submissionTimeMs}, ${lastFillTimeMs}] ms.`,
      details: {
        windowStartMs: order.submissionTimeMs,
        windowEndMs: lastFillTimeMs,
      },
    });
  } else {
    intervalVwapRational = intervalNotional.div(intervalVolume);
  }

  if (!feeSupported) {
    arrivalReasonCodes.push('UNSUPPORTED_FEE_CURRENCY');
    intervalReasonCodes.push('UNSUPPORTED_FEE_CURRENCY');
  }
  if (hasFatalFillConflict) {
    arrivalReasonCodes.push('CONFLICTING_DUPLICATE_ID');
  } else if (totalFilledQty.isZero()) {
    arrivalReasonCodes.push('ZERO_FILLS');
  }

  const arrivalBenchmark = computeBenchmarkOutcome({
    benchmarkKind: 'ARRIVAL_MIDPOINT',
    benchmarkPrice: arrivalMidRational,
    fillAvg: fillAvgRational,
    totalQty: totalFilledQty,
    multiplier,
    side: order.side,
    totalSignedFee: feeSupported ? totalSignedFee : null,
    feeSupported,
    reasonCodes: Array.from(new Set(arrivalReasonCodes)),
  });

  const intervalVwapBenchmark = computeBenchmarkOutcome({
    benchmarkKind: 'INTERVAL_VWAP',
    benchmarkPrice: intervalVwapRational,
    fillAvg: fillAvgRational,
    totalQty: totalFilledQty,
    multiplier,
    side: order.side,
    totalSignedFee: feeSupported ? totalSignedFee : null,
    feeSupported,
    reasonCodes: Array.from(new Set(intervalReasonCodes)),
  });

  const l2BookWalk = evaluateL2BookWalk({
    snapshots: l2Snapshots,
    venue: order.venue,
    instrument: order.instrument,
    side: order.side,
    targetQuantity: totalFilledQty.isPositive() ? totalFilledQty : submittedQty,
    submissionTimeMs: order.submissionTimeMs,
    maxQuoteAgeMs: manifest.maxQuoteAgeMs,
    arrivalMidpoint: arrivalMidRational,
    fillAveragePrice: fillAvgRational,
  });

  return {
    datasetId: manifest.datasetId,
    order,
    instrument: manifest.instrument,
    venue: order.venue,
    clockBasis: manifest.clockBasis,
    maxQuoteAgeMs: manifest.maxQuoteAgeMs,
    executionStatus,
    submittedQuantity: submittedQty.formatExactOrMaxScale(8),
    filledQuantity: totalFilledQty.formatExactOrMaxScale(8),
    residualQuantity: residualQty.formatExactOrMaxScale(8),
    fillRatio: fillRatio.formatFixed(4),
    fillPercentage: fillPercentage.formatFixed(2),
    fillAveragePrice: fillAvgRational ? fillAvgRational.formatFixed(2) : null,
    fillAveragePriceExact: fillAvgRational ? fillAvgRational.formatExactOrMaxScale(8) : null,
    totalSignedFeeQuote:
      !hasFatalFillConflict && feeSupported && totalFilledQty.isPositive()
        ? totalSignedFee.formatExactOrMaxScale(8)
        : null,
    feeCurrency: feeSupported ? quoteCurrency : null,
    lastFillTimeMs,
    executionWindowMs: lastFillTimeMs !== null ? lastFillTimeMs - order.submissionTimeMs : null,
    arrivalQuote,
    arrivalBenchmark,
    intervalVwapBenchmark,
    intervalMarketPrintCount: eligibleIntervalPrints.length,
    intervalMarketVolume: intervalVolume.formatExactOrMaxScale(8),
    missingReasons,
    auditNotices,
    duplicateFillsIgnored,
    invalidQuotesSkipped,
    conflictingFills,
    excludedLateQuotes,
    fills: evaluatedFills,
    eligibleIntervalPrints,
    l2BookWalk,
    benchmarkPolicy: {
      arrivalPolicy: `Last valid uncrossed midpoint with receiptTimeMs <= submissionTimeMs (ties broken by ingestionSeq ASC); max quote age ${manifest.maxQuoteAgeMs} ms.`,
      intervalVwapPolicy:
        'Volume-weighted average price of eligible market prints with positive size where submissionTimeMs <= receiptTimeMs <= lastFillTimeMs (inclusive).',
      costFormula:
        'priceCostBps = 10,000 * s * (F - B) / B; feeCostBps = 10,000 * signedFee / (Q * B * multiplier); allInBps = priceCostBps + feeCostBps (positive = worse for trader).',
      roundingPolicy:
        'Exact BigInt rational intermediate arithmetic; Round-Half-Away-From-Zero at presentation boundary (2 decimals for prices and bps).',
    },
  };
}
