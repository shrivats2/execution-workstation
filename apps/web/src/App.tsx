import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { getOrderDrilldown, listDatasets, listOrders } from './api';
import { BurstProfiler } from './components/BurstProfiler';
import { ExecutionChart } from './components/ExecutionChart';
import type { DatasetSummary, OrderDrilldownResponse, OrderSummaryItem } from './types';

type ActiveBenchmark = 'ARRIVAL_MIDPOINT' | 'INTERVAL_VWAP';
type AuditTab = 'QUOTES' | 'TRADES' | 'CONFLICTS_AND_DEDUP' | 'MANIFEST';

function formatUtcTimestamp(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').replace('Z', ' UTC');
}

function formatBps(bps: string | null): string {
  if (bps === null) return 'Unavailable';
  const n = Number(bps);
  return `${n > 0 ? '+' : ''}${bps} bps`;
}

function costToneClass(bps: string | null): string {
  if (bps === null) return 'tone-muted';
  const n = Number(bps);
  if (n > 0) return 'tone-worse';
  if (n < 0) return 'tone-better';
  return 'tone-neutral';
}

export function App() {
  const [datasets, setDatasets] = useState<DatasetSummary[]>([]);
  const [selectedDatasetId, setSelectedDatasetId] = useState<string>('');
  const [orders, setOrders] = useState<OrderSummaryItem[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState<string>('');
  const [drilldown, setDrilldown] = useState<OrderDrilldownResponse | null>(null);
  const [activeBenchmark, setActiveBenchmark] = useState<ActiveBenchmark>('ARRIVAL_MIDPOINT');
  const [selectedFillId, setSelectedFillId] = useState<string | null>(null);
  const [auditTab, setAuditTab] = useState<AuditTab>('QUOTES');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const orderButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    setError(null);
    listDatasets(ac.signal)
      .then((list) => {
        setDatasets(list);
        const preferred =
          list.find((d) => d.manifest.datasetId === 'golden-sol-usdc-v1')?.manifest.datasetId ??
          list[0]?.manifest.datasetId ??
          '';
        setSelectedDatasetId(preferred);
      })
      .catch((err) => {
        if (!ac.signal.aborted) {
          setError(err instanceof Error ? err.message : 'Failed to load datasets');
        }
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoading(false);
      });
    return () => ac.abort();
  }, []);

  useEffect(() => {
    if (!selectedDatasetId) return;
    const ac = new AbortController();
    setError(null);
    setSelectedFillId(null);
    listOrders(selectedDatasetId, ac.signal)
      .then((res) => {
        setOrders(res.orders);
        const preferredOrder =
          res.orders.find((o) => o.orderId === 'ORD-GOLDEN-BUY')?.orderId ??
          res.orders[0]?.orderId ??
          '';
        setSelectedOrderId(preferredOrder);
      })
      .catch((err) => {
        if (!ac.signal.aborted) {
          setError(err instanceof Error ? err.message : 'Failed to load orders');
        }
      });
    return () => ac.abort();
  }, [selectedDatasetId]);

  useEffect(() => {
    if (!selectedDatasetId || !selectedOrderId) return;
    const ac = new AbortController();
    setError(null);
    setSelectedFillId(null);
    getOrderDrilldown(selectedDatasetId, selectedOrderId, ac.signal)
      .then((res) => {
        setDrilldown(res);
      })
      .catch((err) => {
        if (!ac.signal.aborted) {
          setError(err instanceof Error ? err.message : 'Failed to load order drilldown');
        }
      });
    return () => ac.abort();
  }, [selectedDatasetId, selectedOrderId]);

  const activeDataset = useMemo(
    () => datasets.find((d) => d.manifest.datasetId === selectedDatasetId) ?? null,
    [datasets, selectedDatasetId],
  );

  const handleOrderKeyDown = (idx: number, e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = Math.min(orders.length - 1, idx + 1);
      orderButtonRefs.current[next]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = Math.max(0, idx - 1);
      orderButtonRefs.current[prev]?.focus();
    }
  };

  const analysis = drilldown?.analysis ?? null;
  const activeBenchmarkOutcome =
    analysis === null
      ? null
      : activeBenchmark === 'ARRIVAL_MIDPOINT'
        ? analysis.arrivalBenchmark
        : analysis.intervalVwapBenchmark;

  return (
    <div className="workstation-shell">
      <header className="top-bar">
        <div className="brand-block">
          <span className="brand-tag">EXECUTION-QUALITY WORKSTATION</span>
          <h1>Trade-Cost Forensics & Benchmark Audit</h1>
        </div>

        <div className="dataset-controls">
          <label htmlFor="dataset-select" className="control-label">
            Fixture / Session
          </label>
          <select
            id="dataset-select"
            data-testid="dataset-select"
            className="dataset-select"
            value={selectedDatasetId}
            onChange={(e) => setSelectedDatasetId(e.target.value)}
          >
            {datasets.map((d) => (
              <option key={d.manifest.datasetId} value={d.manifest.datasetId}>
                {d.manifest.datasetId} · {d.manifest.provenance} ({d.counts.orders} orders)
              </option>
            ))}
          </select>
        </div>
      </header>

      {activeDataset && (
        <section className="manifest-strip" data-testid="manifest-strip">
          <span className="pill pill-provenance">{activeDataset.manifest.provenance}</span>
          <span className="pill">
            Venue: <strong>{activeDataset.manifest.venue}</strong>
          </span>
          <span className="pill">
            Instrument: <strong>{activeDataset.manifest.instrument.symbol}</strong> (mult{' '}
            {activeDataset.manifest.instrument.multiplier}{' '}
            {activeDataset.manifest.instrument.units})
          </span>
          <span className="pill">
            Clock: <strong>{activeDataset.manifest.clockBasis}</strong> (
            {activeDataset.manifest.timestampPrecision})
          </span>
          <span className="pill">
            Max Quote Age: <strong className="mono">{activeDataset.manifest.maxQuoteAgeMs} ms</strong>
          </span>
          <span
            className="pill mono"
            title={`SHA-256 Digest: ${activeDataset.manifest.digest.value}`}
          >
            SHA-256: {activeDataset.manifest.digest.value.slice(0, 12)}…
          </span>
        </section>
      )}

      {error && (
        <div className="error-banner" role="alert">
          <strong>API Error:</strong> {error}
        </div>
      )}

      {loading && datasets.length === 0 ? (
        <div className="loading-state">Loading Parquet datasets from DuckDB…</div>
      ) : (
        <main className="main-grid">
          {/* Left rail: Keyboard-navigable Order List */}
          <aside className="order-list-panel" aria-label="Parent orders">
            <div className="panel-header">
              <h2>Parent Orders ({orders.length})</h2>
              <span className="muted-hint">↑/↓ + Enter</span>
            </div>
            <div className="order-list" role="listbox" aria-label="Orders">
              {orders.map((ord, idx) => {
                const isSelected = ord.orderId === selectedOrderId;
                return (
                  <button
                    key={ord.orderId}
                    ref={(el) => {
                      orderButtonRefs.current[idx] = el;
                    }}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-testid={`order-item-${ord.orderId}`}
                    className={`order-card ${isSelected ? 'selected' : ''}`}
                    onClick={() => setSelectedOrderId(ord.orderId)}
                    onKeyDown={(e) => handleOrderKeyDown(idx, e)}
                  >
                    <div className="order-card-top">
                      <span className="order-id mono">{ord.orderId}</span>
                      <span className={`side-badge side-${ord.side.toLowerCase()}`}>
                        {ord.side}
                      </span>
                    </div>
                    <div className="order-card-mid">
                      <span className="mono">
                        {ord.filledQuantity}/{ord.submittedQuantity}{' '}
                        {activeDataset?.manifest.instrument.baseAsset ?? 'SOL'} (
                        {ord.fillPercentage}%)
                      </span>
                      <span className={`status-badge status-${ord.executionStatus.toLowerCase()}`}>
                        {ord.executionStatus}
                      </span>
                    </div>
                    <div className="order-card-bot mono">
                      <span>Avg: {ord.fillAveragePrice ?? '—'}</span>
                      <span className={costToneClass(ord.arrivalAllInCostBps)}>
                        All-in: {formatBps(ord.arrivalAllInCostBps)}
                      </span>
                    </div>
                    {ord.missingReasonCodes.length > 0 && (
                      <div className="order-card-reasons">
                        {ord.missingReasonCodes.map((code) => (
                          <span key={code} className="reason-chip">
                            {code}
                          </span>
                        ))}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Right pane: Execution Forensics Drilldown */}
          <section className="drilldown-pane" data-testid="drilldown-pane">
            {analysis && drilldown && activeBenchmarkOutcome && (
              <>
                <div className="drilldown-header">
                  <div>
                    <div className="drilldown-title-row">
                      <h2 className="mono" data-testid="drilldown-order-id">
                        {analysis.order.orderId}
                      </h2>
                      <span className={`side-badge side-${analysis.order.side.toLowerCase()}`}>
                        {analysis.order.side}
                      </span>
                      <span
                        className={`status-badge status-${analysis.executionStatus.toLowerCase()}`}
                        data-testid="execution-status-badge"
                      >
                        {analysis.executionStatus} ({analysis.fillPercentage}%)
                      </span>
                    </div>
                    <p className="order-note">
                      {analysis.order.note ??
                        `${analysis.instrument.symbol} on ${analysis.venue} (${analysis.order.orderType})`}
                    </p>
                    <p className="order-timestamps mono">
                      Submitted: {formatUtcTimestamp(analysis.order.submissionTimeMs)} · Filled:{' '}
                      {analysis.filledQuantity} {analysis.instrument.baseAsset} · Residual:{' '}
                      {analysis.residualQuantity} {analysis.instrument.baseAsset}
                      {analysis.executionWindowMs !== null
                        ? ` · Execution Window: ${analysis.executionWindowMs} ms`
                        : ''}
                    </p>
                  </div>

                  {/* Benchmark Switcher */}
                  <div className="benchmark-switcher" role="tablist" aria-label="Benchmark selector">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeBenchmark === 'ARRIVAL_MIDPOINT'}
                      data-testid="benchmark-tab-arrival"
                      className={`switch-btn ${activeBenchmark === 'ARRIVAL_MIDPOINT' ? 'active' : ''}`}
                      onClick={() => setActiveBenchmark('ARRIVAL_MIDPOINT')}
                    >
                      Arrival Midpoint
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeBenchmark === 'INTERVAL_VWAP'}
                      data-testid="benchmark-tab-vwap"
                      className={`switch-btn ${activeBenchmark === 'INTERVAL_VWAP' ? 'active' : ''}`}
                      onClick={() => setActiveBenchmark('INTERVAL_VWAP')}
                    >
                      Interval Market VWAP
                    </button>
                  </div>
                </div>

                {/* Typed Missing / Degraded Reasons Banner */}
                {analysis.missingReasons.length > 0 && (
                  <div className="reasons-panel" data-testid="missing-reasons-panel" role="status">
                    {analysis.missingReasons.map((r, i) => (
                      <div key={`${r.code}-${i}`} className={`reason-row reason-${r.severity.toLowerCase()}`}>
                        <span className="reason-code mono" data-testid={`reason-code-${r.code}`}>
                          {r.code}
                        </span>
                        <span>{r.message}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Primary KPI Cards */}
                <div className="kpi-grid">
                  <div className="kpi-card">
                    <span className="kpi-label">Fill-Weighted Avg (F)</span>
                    <strong className="kpi-value mono" data-testid="kpi-fill-avg">
                      {analysis.fillAveragePrice !== null
                        ? `${analysis.fillAveragePrice} ${analysis.instrument.quoteCurrency}`
                        : 'Unavailable'}
                    </strong>
                    <span className="kpi-sub mono">
                      Q = {analysis.filledQuantity} / {analysis.submittedQuantity}{' '}
                      {analysis.instrument.baseAsset} ({analysis.fillPercentage}%)
                    </span>
                  </div>

                  <div className="kpi-card">
                    <span className="kpi-label">
                      {activeBenchmark === 'ARRIVAL_MIDPOINT'
                        ? 'Arrival Midpoint (A)'
                        : 'Market Interval VWAP (M)'}
                    </span>
                    <strong className="kpi-value mono" data-testid="kpi-benchmark-price">
                      {activeBenchmarkOutcome.benchmarkPrice !== null
                        ? `${activeBenchmarkOutcome.benchmarkPrice} ${analysis.instrument.quoteCurrency}`
                        : 'Unavailable'}
                    </strong>
                    <span className="kpi-sub mono" data-testid="kpi-benchmark-meta">
                      {activeBenchmark === 'ARRIVAL_MIDPOINT'
                        ? analysis.arrivalQuote
                          ? `${analysis.arrivalQuote.quoteId} · Age: ${analysis.arrivalQuote.quoteAgeMs} ms${analysis.arrivalQuote.isStale ? ' (STALE)' : ''}`
                          : 'No pre-submission quote'
                        : `${analysis.intervalMarketPrintCount} print(s) · Vol: ${analysis.intervalMarketVolume} ${analysis.instrument.baseAsset}`}
                    </span>
                  </div>

                  <div className="kpi-card">
                    <span className="kpi-label">Price Cost</span>
                    <strong
                      className={`kpi-value mono ${costToneClass(activeBenchmarkOutcome.priceCostBps)}`}
                      data-testid="kpi-price-cost"
                    >
                      {formatBps(activeBenchmarkOutcome.priceCostBps)}
                    </strong>
                    <span className="kpi-sub mono">
                      10,000 × s × (F − B) / B (s = {analysis.order.side === 'BUY' ? '+1' : '-1'})
                    </span>
                  </div>

                  <div className="kpi-card">
                    <span className="kpi-label">Signed Fee Cost</span>
                    <strong
                      className={`kpi-value mono ${costToneClass(activeBenchmarkOutcome.feeCostBps)}`}
                      data-testid="kpi-fee-cost"
                    >
                      {formatBps(activeBenchmarkOutcome.feeCostBps)}
                    </strong>
                    <span className="kpi-sub mono">
                      {analysis.totalSignedFeeQuote !== null
                        ? `Total fee: ${analysis.totalSignedFeeQuote} ${analysis.feeCurrency}`
                        : 'Fee currency unsupported or zero fills'}
                    </span>
                  </div>

                  <div className="kpi-card kpi-card-highlight">
                    <span className="kpi-label">All-In Cost ({activeBenchmark === 'ARRIVAL_MIDPOINT' ? 'vs Arrival' : 'vs VWAP'})</span>
                    <strong
                      className={`kpi-value mono ${costToneClass(activeBenchmarkOutcome.allInCostBps)}`}
                      data-testid="kpi-all-in-cost"
                    >
                      {formatBps(activeBenchmarkOutcome.allInCostBps)}
                    </strong>
                    <span className="kpi-sub mono">
                      {activeBenchmark === 'ARRIVAL_MIDPOINT'
                        ? `Interval VWAP: ${analysis.intervalVwapBenchmark.benchmarkPrice ?? 'Unavailable'}`
                        : `Arrival All-In: ${formatBps(analysis.arrivalBenchmark.allInCostBps)}`}
                    </span>
                  </div>
                </div>

                {/* Raw Arithmetic Inspection Box (Page 6: inspect raw numbers behind benchmark change) */}
                <div className="arithmetic-box">
                  <div className="arithmetic-row">
                    <span className="metric-label">Exact Arithmetic Policy</span>
                    <span className="mono">{analysis.benchmarkPolicy.costFormula}</span>
                  </div>
                  <div className="arithmetic-row">
                    <span className="metric-label">Both Benchmarks Side-by-Side</span>
                    <span className="mono" data-testid="side-by-side-summary">
                      Arrival Mid: {analysis.arrivalBenchmark.benchmarkPrice ?? 'N/A'} (All-in{' '}
                      {formatBps(analysis.arrivalBenchmark.allInCostBps)}) | Interval VWAP:{' '}
                      <strong data-testid="interval-vwap-value">
                        {analysis.intervalVwapBenchmark.benchmarkPrice ?? 'N/A'}
                      </strong>{' '}
                      (Price {formatBps(analysis.intervalVwapBenchmark.priceCostBps)}, All-in{' '}
                      {formatBps(analysis.intervalVwapBenchmark.allInCostBps)})
                    </span>
                  </div>
                  {analysis.auditNotices.length > 0 && (
                    <div className="arithmetic-row">
                      <span className="metric-label">Audit Notices</span>
                      <span className="mono">{analysis.auditNotices.join(' · ')}</span>
                    </div>
                  )}
                </div>

                {/* Timeline Chart */}
                <ExecutionChart
                  submissionTimeMs={drilldown.timeline.submissionTimeMs}
                  lastFillTimeMs={drilldown.timeline.lastFillTimeMs}
                  quotes={drilldown.timeline.quotes}
                  trades={drilldown.timeline.trades}
                  fills={analysis.fills}
                  excludedLateQuotes={analysis.excludedLateQuotes}
                  arrivalMidpoint={analysis.arrivalQuote?.midpoint ?? null}
                  intervalVwap={analysis.intervalVwapBenchmark.benchmarkPriceExact}
                  selectedFillId={selectedFillId}
                  onSelectFill={setSelectedFillId}
                />

                {/* Plain Fill-by-Fill Data Table (linked to plotted points) */}
                <div className="table-panel">
                  <div className="panel-header">
                    <h3>Linked Execution Fills ({analysis.fills.length})</h3>
                    <span className="muted-hint">
                      Prevailing bid/ask resolved strictly at each fill receiptTimeMs
                    </span>
                  </div>
                  <div className="table-scroll" data-testid="fills-table-scroll">
                    <table className="data-table" data-testid="fills-table">
                      <thead>
                        <tr>
                          <th>Fill ID</th>
                          <th>Role</th>
                          <th>Receipt Δ</th>
                          <th>Seq</th>
                          <th>Qty ({analysis.instrument.baseAsset})</th>
                          <th>Price ({analysis.instrument.quoteCurrency})</th>
                          <th>Prevailing Quote (Bid / Ask)</th>
                          <th>Quote Age</th>
                          <th>vs Arrival</th>
                          <th>vs Prev Mid</th>
                          <th>Signed Fee</th>
                        </tr>
                      </thead>
                      <tbody>
                        {analysis.fills.length === 0 ? (
                          <tr>
                            <td colSpan={11} className="empty-cell">
                              No fills linked to this parent order.
                            </td>
                          </tr>
                        ) : (
                          analysis.fills.map((f) => {
                            const isSelected = selectedFillId === f.venueFillId;
                            return (
                              <tr
                                key={f.venueFillId}
                                data-testid={`fill-row-${f.venueFillId}`}
                                className={isSelected ? 'selected-row' : ''}
                                onClick={() =>
                                  setSelectedFillId(isSelected ? null : f.venueFillId)
                                }
                              >
                                <td className="mono">{f.venueFillId}</td>
                                <td>{f.liquidityRole}</td>
                                <td className="mono">
                                  +{f.receiptTimeMs - analysis.order.submissionTimeMs} ms
                                </td>
                                <td className="mono">{f.ingestionSeq}</td>
                                <td className="mono">{f.quantity}</td>
                                <td className="mono">{f.price}</td>
                                <td className="mono">
                                  {f.prevailingQuote
                                    ? `${f.prevailingQuote.bidPrice} / ${f.prevailingQuote.askPrice} (${f.prevailingQuote.quoteId})`
                                    : 'Unavailable'}
                                </td>
                                <td className="mono">
                                  {f.prevailingQuote ? `${f.prevailingQuote.quoteAgeMs} ms` : '—'}
                                </td>
                                <td className={`mono ${costToneClass(f.slippageVsArrivalBps)}`}>
                                  {formatBps(f.slippageVsArrivalBps)}
                                </td>
                                <td className={`mono ${costToneClass(f.slippageVsPrevailingMidBps)}`}>
                                  {formatBps(f.slippageVsPrevailingMidBps)}
                                </td>
                                <td className="mono">
                                  {f.feeAmount} {f.feeCurrency}
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Raw Input Rows & Provenance Audit Tabs */}
                <div className="table-panel">
                  <div className="panel-header">
                    <h3>Raw Input Audit Trail (Parquet Source)</h3>
                    <div className="audit-tabs">
                      {(
                        [
                          ['QUOTES', `Quotes (${drilldown.timeline.quotes.length})`],
                          ['TRADES', `Market Prints (${drilldown.timeline.trades.length})`],
                          [
                            'CONFLICTS_AND_DEDUP',
                            `Conflicts & Late (${analysis.conflictingFills.length + analysis.excludedLateQuotes.length})`,
                          ],
                          ['MANIFEST', 'Manifest & Policy'],
                        ] as const
                      ).map(([tab, label]) => (
                        <button
                          key={tab}
                          type="button"
                          className={`tab-btn ${auditTab === tab ? 'active' : ''}`}
                          onClick={() => setAuditTab(tab)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {auditTab === 'QUOTES' && (
                    <div className="table-scroll">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Quote ID</th>
                            <th>Phase</th>
                            <th>Event Time Δ</th>
                            <th>Receipt Time Δ</th>
                            <th>Seq</th>
                            <th>Bid</th>
                            <th>Ask</th>
                            <th>Midpoint</th>
                          </tr>
                        </thead>
                        <tbody>
                          {drilldown.timeline.quotes.map((q) => (
                            <tr key={q.quoteId}>
                              <td className="mono">{q.quoteId}</td>
                              <td>
                                <span className={`phase-chip phase-${q.phase.toLowerCase()}`}>
                                  {q.phase}
                                </span>
                              </td>
                              <td className="mono">
                                {q.eventTimeMs - analysis.order.submissionTimeMs} ms
                              </td>
                              <td className="mono">
                                {q.receiptTimeMs - analysis.order.submissionTimeMs} ms
                              </td>
                              <td className="mono">{q.ingestionSeq}</td>
                              <td className="mono">{q.bidPrice}</td>
                              <td className="mono">{q.askPrice}</td>
                              <td className="mono">{q.midpoint}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {auditTab === 'TRADES' && (
                    <div className="table-scroll">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Trade ID</th>
                            <th>Phase</th>
                            <th>Receipt Time Δ</th>
                            <th>Seq</th>
                            <th>Side</th>
                            <th>Price</th>
                            <th>Quantity</th>
                          </tr>
                        </thead>
                        <tbody>
                          {drilldown.timeline.trades.map((t) => (
                            <tr key={t.tradeId}>
                              <td className="mono">{t.tradeId}</td>
                              <td>
                                <span className={`phase-chip phase-${t.phase.toLowerCase()}`}>
                                  {t.phase}
                                </span>
                              </td>
                              <td className="mono">
                                {t.receiptTimeMs - analysis.order.submissionTimeMs} ms
                              </td>
                              <td className="mono">{t.ingestionSeq}</td>
                              <td>{t.aggressorSide}</td>
                              <td className="mono">{t.price}</td>
                              <td className="mono">{t.quantity}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {auditTab === 'CONFLICTS_AND_DEDUP' && (
                    <div className="audit-details">
                      <p className="mono">
                        Duplicate Fills Ignored: {analysis.duplicateFillsIgnored} · Conflicting Fill
                        IDs: {analysis.conflictingFills.length} · Excluded Late Quotes:{' '}
                        {analysis.excludedLateQuotes.length} · Invalid Quotes Skipped:{' '}
                        {analysis.invalidQuotesSkipped}
                      </p>
                      {analysis.excludedLateQuotes.length > 0 && (
                        <div className="sub-audit-block">
                          <h4>Excluded Late-Arriving Quotes (Causality Protection)</h4>
                          {analysis.excludedLateQuotes.map((ex) => (
                            <div key={ex.quote.quoteId} className="mono audit-item">
                              {ex.quote.quoteId}: eventTime Δ = {ex.eventTimeDeltaMs} ms, receiptTime
                              Δ = +{ex.receiptTimeDeltaMs} ms (arrived after submit; excluded from
                              arrival midpoint {ex.midpoint}).
                            </div>
                          ))}
                        </div>
                      )}
                      {analysis.conflictingFills.length > 0 && (
                        <div className="sub-audit-block">
                          <h4>Conflicting Duplicate Venue Fill IDs</h4>
                          {analysis.conflictingFills.map((c) => (
                            <div key={c.venueFillId} className="mono audit-item">
                              {c.venueFillId}: differing fields [{c.differingFields.join(', ')}] —
                              existing price {c.existing.price} vs conflicting price{' '}
                              {c.conflicting.price}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {auditTab === 'MANIFEST' && (
                    <pre className="manifest-json mono">
                      {JSON.stringify(
                        {
                          manifest: drilldown.manifest,
                          benchmarkPolicy: analysis.benchmarkPolicy,
                        },
                        null,
                        2,
                      )}
                    </pre>
                  )}
                </div>

                {/* Live Burst Replay & Frame-Time Profiler */}
                <BurstProfiler datasetId={selectedDatasetId} />
              </>
            )}
          </section>
        </main>
      )}
    </div>
  );
}
