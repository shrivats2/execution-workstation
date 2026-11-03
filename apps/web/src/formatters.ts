import type { OrderExecutionAnalysis } from '@ew/domain';
import type { OrderSummaryItem } from './types';

export function friendlyOrderLabel(orderId: string): string {
  const labels: Record<string, string> = {
    'ORD-GOLDEN-BUY': 'Golden Buy (Beats VWAP, Loses Arrival)',
    'ORD-MIRRORED-SELL': 'Mirrored Sell (Maker Rebate)',
    'ORD-PARTIAL-TWAP': 'Partial TWAP Slice (50% Filled)',
    'ORD-DEDUP-TIE': 'Tie-Break & Duplicate Dedup',
    'ORD-STALE-FAIL': 'Stale Quote (5,001ms > 5,000ms)',
    'ORD-STALE-PASS': 'Freshness Boundary (5,000ms Valid)',
    'ORD-MISSING-QUOTE': 'Missing Pre-Submit Quote',
    'ORD-ZERO-FILLS': 'Unfilled Order (Zero Fills)',
    'ORD-NO-PRINTS': 'Empty Market Print Window',
    'ORD-UNSUPPORTED-FX': 'Unsupported Fee Currency (BTC)',
    'ORD-CONFLICT-FILL': 'Conflicting Duplicate Fill ID',
    'ORD-BURST-TWAP': '5,000-Update Burst TWAP',
    'ORD-CB-SWEEP-25': 'Coinbase L2 Sweep (25 SOL Buy)',
    'ORD-CB-PASSIVE-40': 'Coinbase L2 Passive/Sweep (40 SOL Sell)',
  };
  return labels[orderId] ?? orderId;
}

export function friendlyDatasetLabel(datasetId: string): string {
  const labels: Record<string, string> = {
    'golden-sol-usdc-v1': 'Golden Audit Cases · SOL-USDC',
    'degraded-cases-v1': 'Failure & Boundary Cases · SOL-USDC',
    'busy-burst-5k': '5,000-Event Burst Workload · SOL-USDC',
    'recorded-coinbase-sol-usd-v1': 'Recorded Coinbase L2 Capture · SOL-USD',
  };
  return labels[datasetId] ?? datasetId;
}

export function formatClockMs(ms: number): string {
  const iso = new Date(ms).toISOString();
  return `${iso.slice(11, 23)} UTC`;
}

export function formatSignedBps(bps: string | null): string {
  if (bps === null) return 'Unavailable';
  const n = Number(bps);
  return `${n > 0 ? '+' : ''}${bps} bps`;
}

export function describeOrderNarrative(analysis: OrderExecutionAnalysis): {
  headline: string;
  subline: string;
  tone: 'good' | 'warn' | 'bad' | 'neutral';
} {
  const asset = analysis.instrument.baseAsset;
  const ccy = analysis.instrument.quoteCurrency;
  const verb = analysis.order.side === 'BUY' ? 'Bought' : 'Sold';

  if (analysis.executionStatus === 'CONFLICT') {
    return {
      headline: `Execution blocked from scoring: conflicting fill records share the same venue fill ID.`,
      subline: `Resolve conflicting payload fields before trusting blended fill price or slippage.`,
      tone: 'bad',
    };
  }

  if (analysis.executionStatus === 'UNFILLED') {
    return {
      headline: `Order for ${analysis.submittedQuantity} ${asset} received zero fills.`,
      subline: analysis.arrivalBenchmark.benchmarkPrice
        ? `Arrival midpoint at submit was ${analysis.arrivalBenchmark.benchmarkPrice} ${ccy} (${analysis.arrivalQuote?.quoteAgeMs ?? 0} ms old).`
        : `No valid arrival quote was observed prior to submission.`,
      tone: 'warn',
    };
  }

  const fillAvg = analysis.fillAveragePrice ?? '—';
  const arr = analysis.arrivalBenchmark;
  const vwap = analysis.intervalVwapBenchmark;

  if (arr.status === 'UNAVAILABLE') {
    const staleReason = analysis.missingReasons.find((r) => r.code === 'STALE_BENCHMARK_QUOTE');
    return {
      headline: `${verb} ${analysis.filledQuantity} of ${analysis.submittedQuantity} ${asset} at ${fillAvg} ${ccy} avg — arrival cost unavailable.`,
      subline: staleReason
        ? staleReason.message
        : `Missing valid pre-submission arrival quote (${analysis.missingReasons.map((r) => r.code).join(', ')}).`,
      tone: 'warn',
    };
  }

  if (arr.feeStatus === 'UNAVAILABLE') {
    return {
      headline: `${verb} ${analysis.filledQuantity} ${asset} at ${fillAvg} ${ccy} avg (${formatSignedBps(arr.priceCostBps)} price slippage); all-in cost unavailable.`,
      subline: `Fees were settled in an unsupported currency without an FX rate, so price cost is shown cleanly without guessing all-in cost.`,
      tone: 'warn',
    };
  }

  const arrAllInNum = Number(arr.allInCostBps ?? 0);
  const vwapPriceNum = vwap.priceCostBps !== null ? Number(vwap.priceCostBps) : null;

  let vwapClause = '';
  if (vwap.benchmarkPrice !== null && vwapPriceNum !== null) {
    if (vwapPriceNum < 0) {
      vwapClause = ` — while beating the ${vwap.benchmarkPrice} ${ccy} market VWAP by ${Math.abs(vwapPriceNum).toFixed(2)} bps.`;
    } else if (vwapPriceNum > 0) {
      vwapClause = ` and trailed the ${vwap.benchmarkPrice} ${ccy} market VWAP by ${vwapPriceNum.toFixed(2)} bps.`;
    }
  }

  const partialPrefix =
    analysis.executionStatus === 'PARTIAL'
      ? `Partially ${verb.toLowerCase()} ${analysis.filledQuantity} of ${analysis.submittedQuantity} ${asset} (${analysis.fillPercentage}%)`
      : `${verb} ${analysis.filledQuantity} ${asset}`;

  return {
    headline: `${partialPrefix} at ${fillAvg} ${ccy} avg (${formatSignedBps(arr.allInCostBps)} all-in vs ${arr.benchmarkPrice} arrival)${vwapClause}`,
    subline: `Price cost ${formatSignedBps(arr.priceCostBps)} + signed fee ${formatSignedBps(arr.feeCostBps)}.${analysis.excludedLateQuotes.length > 0 ? ` Excluded ${analysis.excludedLateQuotes.length} late-arriving quote from arrival.` : ''}`,
    tone: arrAllInNum <= 0 ? 'good' : vwapPriceNum !== null && vwapPriceNum < 0 ? 'neutral' : 'warn',
  };
}

export function getCostLabel(bps: string | null): 'Favorable' | 'Cost' | 'Neutral' | 'Unavailable' {
  if (bps === null) return 'Unavailable';
  const n = Number(bps);
  if (n < 0) return 'Favorable';
  if (n > 0) return 'Cost';
  return 'Neutral';
}

export function orderCardCostBadge(ord: OrderSummaryItem): string {
  if (ord.arrivalAllInCostBps !== null) {
    return formatSignedBps(ord.arrivalAllInCostBps);
  }
  if (ord.arrivalPriceCostBps !== null) {
    return `${formatSignedBps(ord.arrivalPriceCostBps)} (price)`;
  }
  return 'Unavailable';
}
