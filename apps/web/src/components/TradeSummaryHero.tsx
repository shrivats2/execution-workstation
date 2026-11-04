import type { OrderExecutionAnalysis } from '@ew/domain';
import { describeOrderNarrative, formatSignedBps, getCostLabel } from '../formatters';

interface TradeSummaryHeroProps {
  readonly analysis: OrderExecutionAnalysis;
  readonly activeBenchmark: 'ARRIVAL_MIDPOINT' | 'INTERVAL_VWAP';
  readonly onChangeBenchmark: (b: 'ARRIVAL_MIDPOINT' | 'INTERVAL_VWAP') => void;
}

export function TradeSummaryHero({
  analysis,
  activeBenchmark,
  onChangeBenchmark,
}: TradeSummaryHeroProps) {
  const narrative = describeOrderNarrative(analysis);
  const outcome =
    activeBenchmark === 'ARRIVAL_MIDPOINT'
      ? analysis.arrivalBenchmark
      : analysis.intervalVwapBenchmark;

  // Build visual price ruler comparing Arrival Midpoint, Fill Average, and Interval VWAP
  const markers: Array<{ label: string; price: number; colorClass: string }> = [];
  if (analysis.arrivalBenchmark.benchmarkPrice !== null) {
    markers.push({
      label: 'Arrival Mid',
      price: Number(analysis.arrivalBenchmark.benchmarkPrice),
      colorClass: 'pin-arrival',
    });
  }
  if (analysis.fillAveragePrice !== null) {
    markers.push({
      label: 'Your Fill Avg',
      price: Number(analysis.fillAveragePrice),
      colorClass: 'pin-fill',
    });
  }
  if (analysis.intervalVwapBenchmark.benchmarkPrice !== null) {
    markers.push({
      label: 'Market VWAP',
      price: Number(analysis.intervalVwapBenchmark.benchmarkPrice),
      colorClass: 'pin-vwap',
    });
  }

  let minP = 0;
  let maxP = 1;
  if (markers.length > 0) {
    const vals = markers.map((m) => m.price);
    const rawMin = Math.min(...vals);
    const rawMax = Math.max(...vals);
    const pad = Math.max(0.25, (rawMax - rawMin) * 0.22);
    minP = rawMin - pad;
    maxP = rawMax + pad;
  }

  const pctOf = (price: number) =>
    Math.max(14, Math.min(86, 14 + ((price - minP) / Math.max(0.0001, maxP - minP)) * 72));

  const costTone =
    outcome.allInCostBps === null
      ? 'muted'
      : Number(outcome.allInCostBps) < 0
        ? 'better'
        : Number(outcome.allInCostBps) > 0
          ? 'worse'
          : 'neutral';

  return (
    <div className="hero-stack">
      {/* Executive plain-English summary card */}
      <div className={`narrative-banner narrative-${narrative.tone}`}>
        <div className="narrative-body">
          <div className="narrative-kicker">Execution Summary</div>
          <p className="narrative-headline">{narrative.headline}</p>
          <p className="narrative-sub">{narrative.subline}</p>
        </div>

        <div className="hero-cost-pill">
          <span className="hero-cost-label">
            {activeBenchmark === 'ARRIVAL_MIDPOINT' ? 'All-In vs Arrival' : 'All-In vs VWAP'}
          </span>
          <strong className={`hero-cost-value mono tone-${costTone}`} data-testid="kpi-all-in-cost">
            {formatSignedBps(outcome.allInCostBps)}
          </strong>
          <span className="hero-cost-hint">
            {getCostLabel(outcome.allInCostBps)} · positive = paid more
          </span>
        </div>
      </div>

      {/* Benchmark comparison switch + KPI grid */}
      <div className="benchmark-bar">
        <div className="benchmark-bar-left">
          <span className="section-eyebrow">Compare Execution Against</span>
          <div className="benchmark-switcher" role="tablist" aria-label="Benchmark selector">
            <button
              type="button"
              role="tab"
              aria-selected={activeBenchmark === 'ARRIVAL_MIDPOINT'}
              data-testid="benchmark-tab-arrival"
              className={`switch-btn ${activeBenchmark === 'ARRIVAL_MIDPOINT' ? 'active' : ''}`}
              onClick={() => onChangeBenchmark('ARRIVAL_MIDPOINT')}
            >
              Arrival Midpoint
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeBenchmark === 'INTERVAL_VWAP'}
              data-testid="benchmark-tab-vwap"
              className={`switch-btn ${activeBenchmark === 'INTERVAL_VWAP' ? 'active' : ''}`}
              onClick={() => onChangeBenchmark('INTERVAL_VWAP')}
            >
              Interval Market VWAP
            </button>
          </div>
        </div>

        <div className="side-by-side-chip mono" data-testid="side-by-side-summary">
          <span>
            Arrival Mid: <strong>{analysis.arrivalBenchmark.benchmarkPrice ?? 'N/A'}</strong>
          </span>
          <span className="chip-sep">·</span>
          <span>
            Market VWAP:{' '}
            <strong data-testid="interval-vwap-value">
              {analysis.intervalVwapBenchmark.benchmarkPrice ?? 'N/A'}
            </strong>
          </span>
        </div>
      </div>

      <div className="kpi-grid">
        <div className="kpi-card">
          <span className="kpi-label">Your Fill Avg (F)</span>
          <strong className="kpi-value mono" data-testid="kpi-fill-avg">
            {analysis.fillAveragePrice !== null
              ? `${analysis.fillAveragePrice} ${analysis.instrument.quoteCurrency}`
              : 'Unavailable'}
          </strong>
          <div className="progress-track" aria-hidden="true">
            <div
              className="progress-fill"
              style={{ width: `${Math.min(100, Number(analysis.fillPercentage))}%` }}
            />
          </div>
          <span className="kpi-sub mono">
            {analysis.filledQuantity} / {analysis.submittedQuantity} {analysis.instrument.baseAsset}{' '}
            ({analysis.fillPercentage}% filled)
          </span>
        </div>

        <div className="kpi-card">
          <span className="kpi-label">
            {activeBenchmark === 'ARRIVAL_MIDPOINT'
              ? 'Arrival Midpoint (A)'
              : 'Market Interval VWAP (M)'}
          </span>
          <strong className="kpi-value mono" data-testid="kpi-benchmark-price">
            {outcome.benchmarkPrice !== null
              ? `${outcome.benchmarkPrice} ${analysis.instrument.quoteCurrency}`
              : 'Unavailable'}
          </strong>
          <span className="kpi-sub mono" data-testid="kpi-benchmark-meta">
            {activeBenchmark === 'ARRIVAL_MIDPOINT'
              ? analysis.arrivalQuote
                ? `${analysis.arrivalQuote.quoteId} · Age ${analysis.arrivalQuote.quoteAgeMs} ms${analysis.arrivalQuote.isStale ? ' (STALE)' : ''}`
                : 'No valid pre-submit quote'
              : `${analysis.intervalMarketPrintCount} print(s) · ${analysis.intervalMarketVolume} ${analysis.instrument.baseAsset}`}
          </span>
        </div>

        <div className="kpi-card">
          <span className="kpi-label">Price Slippage</span>
          <strong
            className={`kpi-value mono ${
              outcome.priceCostBps === null
                ? 'tone-muted'
                : Number(outcome.priceCostBps) > 0
                  ? 'tone-worse'
                  : Number(outcome.priceCostBps) < 0
                    ? 'tone-better'
                    : 'tone-neutral'
            }`}
            data-testid="kpi-price-cost"
          >
            {formatSignedBps(outcome.priceCostBps)}
          </strong>
          <span className="kpi-sub">
            {outcome.priceCostBps === null
              ? 'Requires both fills & benchmark'
              : Number(outcome.priceCostBps) > 0
                ? 'Filled worse than benchmark price'
                : Number(outcome.priceCostBps) < 0
                  ? 'Filled better than benchmark price'
                  : 'Matched benchmark price exactly'}
          </span>
        </div>

        <div className="kpi-card">
          <span className="kpi-label">Fees / Maker Rebate</span>
          <strong
            className={`kpi-value mono ${
              outcome.feeCostBps === null
                ? 'tone-muted'
                : Number(outcome.feeCostBps) > 0
                  ? 'tone-worse'
                  : Number(outcome.feeCostBps) < 0
                    ? 'tone-better'
                    : 'tone-neutral'
            }`}
            data-testid="kpi-fee-cost"
          >
            {formatSignedBps(outcome.feeCostBps)}
          </strong>
          <span className="kpi-sub mono">
            {analysis.totalSignedFeeQuote !== null
              ? `${Number(analysis.totalSignedFeeQuote) < 0 ? 'Rebate' : Number(analysis.totalSignedFeeQuote) > 0 ? 'Paid' : 'Zero fee'} ${analysis.totalSignedFeeQuote} ${analysis.feeCurrency}`
              : 'Fee currency unsupported or unfilled'}
          </span>
        </div>
      </div>

      {/* Visual Price Comparison Ruler */}
      {markers.length >= 2 && (
        <div className="price-ruler-card">
          <div className="price-ruler-head">
            <span className="section-eyebrow">Price Comparison Scale ({analysis.instrument.quoteCurrency})</span>
            <span className="muted-hint">
              Visual position of your fill price vs arrival & market average
            </span>
          </div>
          <div className="price-ruler-track">
            <div className="price-ruler-line" />
            {markers.map((m, idx) => {
              const pct = pctOf(m.price);
              const crowdedBottom =
                idx === 0 &&
                markers[2] !== undefined &&
                Math.abs(pctOf(markers[2].price) - pct) < 26;
              const crowdedBottomRight =
                idx === 2 &&
                markers[0] !== undefined &&
                Math.abs(pct - pctOf(markers[0].price)) < 26;
              const alignStyle = crowdedBottom
                ? { transform: 'translateX(-88%)' }
                : crowdedBottomRight
                  ? { transform: 'translateX(-12%)' }
                  : undefined;

              return (
                <div
                  key={`${m.label}-${idx}`}
                  className={`price-pin ${m.colorClass}`}
                  style={{ left: `${pct}%` }}
                >
                  <span className="pin-dot" />
                  <div
                    className={`pin-label ${idx % 2 === 1 ? 'pin-label-top' : 'pin-label-bot'}`}
                    style={alignStyle}
                  >
                    <span className="pin-name">{m.label}</span>
                    <strong className="mono">${m.price.toFixed(2)}</strong>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
