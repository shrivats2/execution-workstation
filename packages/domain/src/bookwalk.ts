import { ExactRational } from './decimal.js';
import type {
  L2BookWalkAnalysis,
  L2BookWalkLevel,
  L2OrderBookSnapshot,
  OrderSide,
} from './types.js';

const TEN_THOUSAND = ExactRational.TEN_THOUSAND;

/**
 * Computes a deterministic counterfactual Level-2 book-walk at submission time using exact
 * rational arithmetic. Never claims passive queue position or hidden liquidity.
 */
export function evaluateL2BookWalk(params: {
  snapshots: readonly L2OrderBookSnapshot[];
  venue: string;
  instrument: string;
  side: OrderSide;
  targetQuantity: ExactRational;
  submissionTimeMs: number;
  maxQuoteAgeMs: number;
  arrivalMidpoint: ExactRational | null;
  fillAveragePrice: ExactRational | null;
}): L2BookWalkAnalysis {
  const {
    snapshots,
    venue,
    instrument,
    side,
    targetQuantity,
    submissionTimeMs,
    maxQuoteAgeMs,
    arrivalMidpoint,
    fillAveragePrice,
  } = params;

  const eligible = snapshots
    .filter(
      (s) =>
        s.venue === venue &&
        s.instrument === instrument &&
        s.receiptTimeMs <= submissionTimeMs,
    )
    .slice()
    .sort((a, b) => {
      if (a.receiptTimeMs !== b.receiptTimeMs) return a.receiptTimeMs - b.receiptTimeMs;
      if (a.ingestionSeq !== b.ingestionSeq) return a.ingestionSeq - b.ingestionSeq;
      return a.snapshotId.localeCompare(b.snapshotId);
    });

  const latest = eligible[eligible.length - 1];
  if (!latest) {
    return {
      status: 'UNAVAILABLE',
      snapshotId: null,
      snapshotReceiptTimeMs: null,
      snapshotAgeMs: null,
      targetQuantity: targetQuantity.formatExactOrMaxScale(8),
      walkedQuantity: '0',
      unfilledQuantity: targetQuantity.formatExactOrMaxScale(8),
      depthExhausted: false,
      levelsConsumed: 0,
      bookWalkVwapPrice: null,
      bookWalkImpactVsArrivalBps: null,
      actualVsBookWalkBps: null,
      levels: [],
      reason: 'No Level-2 order book snapshot recorded in this session prior to submission.',
    };
  }

  const ageMs = submissionTimeMs - latest.receiptTimeMs;
  if (ageMs > maxQuoteAgeMs) {
    return {
      status: 'UNAVAILABLE',
      snapshotId: latest.snapshotId,
      snapshotReceiptTimeMs: latest.receiptTimeMs,
      snapshotAgeMs: ageMs,
      targetQuantity: targetQuantity.formatExactOrMaxScale(8),
      walkedQuantity: '0',
      unfilledQuantity: targetQuantity.formatExactOrMaxScale(8),
      depthExhausted: false,
      levelsConsumed: 0,
      bookWalkVwapPrice: null,
      bookWalkImpactVsArrivalBps: null,
      actualVsBookWalkBps: null,
      levels: [],
      reason: `Latest L2 snapshot ${latest.snapshotId} is ${ageMs} ms old (> ${maxQuoteAgeMs} ms).`,
    };
  }

  const rawBookSide = side === 'BUY' ? latest.asks : latest.bids;
  const parsedSide = rawBookSide
    .map((lvl) => ({
      price: ExactRational.parse(lvl.price),
      size: ExactRational.parse(lvl.size),
    }))
    .filter((lvl) => lvl.price.isPositive() && lvl.size.isPositive())
    .sort((a, b) => (side === 'BUY' ? a.price.cmp(b.price) : b.price.cmp(a.price)));

  let remaining = targetQuantity;
  let cumulative = ExactRational.ZERO;
  let totalNotional = ExactRational.ZERO;
  const walkedLevels: L2BookWalkLevel[] = [];

  for (let i = 0; i < parsedSide.length; i += 1) {
    if (!remaining.isPositive()) break;
    const lvl = parsedSide[i]!;
    const consumed = remaining.cmp(lvl.size) <= 0 ? remaining : lvl.size;
    const notional = consumed.mul(lvl.price);
    cumulative = cumulative.add(consumed);
    totalNotional = totalNotional.add(notional);
    remaining = remaining.sub(consumed);

    walkedLevels.push({
      levelIndex: i + 1,
      price: lvl.price.formatFixed(2),
      availableSize: lvl.size.formatExactOrMaxScale(8),
      consumedSize: consumed.formatExactOrMaxScale(8),
      cumulativeSize: cumulative.formatExactOrMaxScale(8),
      levelNotionalQuote: notional.formatFixed(2),
    });
  }

  if (!cumulative.isPositive()) {
    return {
      status: 'UNAVAILABLE',
      snapshotId: latest.snapshotId,
      snapshotReceiptTimeMs: latest.receiptTimeMs,
      snapshotAgeMs: ageMs,
      targetQuantity: targetQuantity.formatExactOrMaxScale(8),
      walkedQuantity: '0',
      unfilledQuantity: targetQuantity.formatExactOrMaxScale(8),
      depthExhausted: true,
      levelsConsumed: 0,
      bookWalkVwapPrice: null,
      bookWalkImpactVsArrivalBps: null,
      actualVsBookWalkBps: null,
      levels: [],
      reason: `No resting ${side === 'BUY' ? 'ask' : 'bid'} liquidity present in L2 snapshot ${latest.snapshotId}.`,
    };
  }

  const bookWalkVwap = totalNotional.div(cumulative);
  const s = side === 'BUY' ? ExactRational.ONE : ExactRational.fromInt(-1);

  const impactVsArrival =
    arrivalMidpoint && arrivalMidpoint.isPositive()
      ? TEN_THOUSAND.mul(s).mul(bookWalkVwap.sub(arrivalMidpoint)).div(arrivalMidpoint).formatFixed(2)
      : null;

  const actualVsBookWalk =
    fillAveragePrice && bookWalkVwap.isPositive()
      ? TEN_THOUSAND.mul(s).mul(fillAveragePrice.sub(bookWalkVwap)).div(bookWalkVwap).formatFixed(2)
      : null;

  return {
    status: 'AVAILABLE',
    snapshotId: latest.snapshotId,
    snapshotReceiptTimeMs: latest.receiptTimeMs,
    snapshotAgeMs: ageMs,
    targetQuantity: targetQuantity.formatExactOrMaxScale(8),
    walkedQuantity: cumulative.formatExactOrMaxScale(8),
    unfilledQuantity: remaining.formatExactOrMaxScale(8),
    depthExhausted: remaining.isPositive(),
    levelsConsumed: walkedLevels.length,
    bookWalkVwapPrice: bookWalkVwap.formatFixed(2),
    bookWalkImpactVsArrivalBps: impactVsArrival,
    actualVsBookWalkBps: actualVsBookWalk,
    levels: walkedLevels,
  };
}
