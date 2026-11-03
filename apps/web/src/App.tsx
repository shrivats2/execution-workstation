import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { getOrderDrilldown, listDatasets, listOrders } from './api';
import { BurstProfiler } from './components/BurstProfiler';
import { CustomLogModal } from './components/CustomLogModal';
import { ExecutionChart } from './components/ExecutionChart';
import { L2BookWalkPanel } from './components/L2BookWalkPanel';
import { TradeSummaryHero } from './components/TradeSummaryHero';
import {
  formatClockMs,
  formatSignedBps,
  friendlyDatasetLabel,
  friendlyOrderLabel,
  orderCardCostBadge,
} from './formatters';
import type {
  CustomEvaluateResponse,
  DatasetSummary,
  OrderDrilldownResponse,
  OrderSummaryItem,
} from './types';

type ActiveBenchmark = 'ARRIVAL_MIDPOINT' | 'INTERVAL_VWAP';
type DetailTab = 'FILLS' | 'L2_DEPTH' | 'MARKET_DATA' | 'AUDIT_AND_MATH' | 'BURST';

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
  const [customSession, setCustomSession] = useState<CustomEvaluateResponse | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);

  const [orders, setOrders] = useState<OrderSummaryItem[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState<string>('');
  const [drilldown, setDrilldown] = useState<OrderDrilldownResponse | null>(null);
  const [activeBenchmark, setActiveBenchmark] = useState<ActiveBenchmark>('ARRIVAL_MIDPOINT');
  const [selectedFillId, setSelectedFillId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTab>('FILLS');
  const [showProvenance, setShowProvenance] = useState(false);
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
    if (customSession) {
      setOrders(customSession.orders);
      const firstId = customSession.orders[0]?.orderId ?? '';
      setSelectedOrderId(firstId);
      setDrilldown(firstId ? (customSession.drilldowns[firstId] ?? null) : null);
      setDetailTab('FILLS');
      setSelectedFillId(null);
      return;
    }

    if (!selectedDatasetId) return;
    const ac = new AbortController();
    setError(null);
    setSelectedFillId(null);
    setDetailTab(selectedDatasetId === 'busy-burst-5k' ? 'BURST' : 'FILLS');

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
  }, [selectedDatasetId, customSession]);

  useEffect(() => {
    if (customSession) {
      setDrilldown(selectedOrderId ? (customSession.drilldowns[selectedOrderId] ?? null) : null);
      setSelectedFillId(null);
      return;
    }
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
  }, [selectedDatasetId, selectedOrderId, customSession]);

  const activeDatasetManifest = useMemo(() => {
    if (customSession) return customSession.manifest;
    return datasets.find((d) => d.manifest.datasetId === selectedDatasetId)?.manifest ?? null;
  }, [datasets, selectedDatasetId, customSession]);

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

  return (
    <div className="workstation-shell">
      <header className="top-bar">
        <div className="brand-block">
          <div className="brand-row">
            <span className="brand-dot" aria-hidden="true" />
            <span className="brand-tag">Execution-Quality Workstation</span>
          </div>
          <h1>Order Execution & Trade-Cost Forensics</h1>
        </div>

        <div className="top-controls">
          {customSession ? (
            <div className="custom-session-pill">
              <span>Custom Log: {customSession.manifest.datasetId}</span>
              <button
                type="button"
                className="provenance-toggle"
                onClick={() => setCustomSession(null)}
              >
                Exit Custom Log
              </button>
            </div>
          ) : (
            <div className="dataset-picker">
              <label htmlFor="dataset-select" className="control-label">
                Session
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
                    {friendlyDatasetLabel(d.manifest.datasetId)} ({d.counts.orders} orders)
                  </option>
                ))}
              </select>
            </div>
          )}

          <button
            type="button"
            className="provenance-toggle"
            data-testid="open-upload-modal-btn"
            onClick={() => setUploadOpen(true)}
          >
            Inspect Custom Log
          </button>

          {activeDatasetManifest && (
            <button
              type="button"
              className={`provenance-toggle ${showProvenance ? 'active' : ''}`}
              onClick={() => setShowProvenance((v) => !v)}
            >
              {showProvenance ? 'Hide Provenance' : 'Provenance & Digest'}
            </button>
          )}
        </div>
      </header>

      {activeDatasetManifest && showProvenance && (
        <section className="manifest-drawer" data-testid="manifest-strip">
          <div className="manifest-item">
            <span className="manifest-key">Provenance</span>
            <strong className="mono">{activeDatasetManifest.provenance}</strong>
          </div>
          <div className="manifest-item">
            <span className="manifest-key">Venue & Pair</span>
            <strong className="mono">
              {activeDatasetManifest.venue} · {activeDatasetManifest.instrument.symbol}
            </strong>
          </div>
          <div className="manifest-item">
            <span className="manifest-key">Multiplier / Units</span>
            <strong className="mono">
              {activeDatasetManifest.instrument.multiplier}{' '}
              {activeDatasetManifest.instrument.units}
            </strong>
          </div>
          <div className="manifest-item">
            <span className="manifest-key">Clock & Freshness</span>
            <strong className="mono">
              {activeDatasetManifest.clockBasis} · Max Age {activeDatasetManifest.maxQuoteAgeMs}ms
            </strong>
          </div>
          <div className="manifest-item">
            <span className="manifest-key">SHA-256 Digest</span>
            <strong className="mono" title={activeDatasetManifest.digest.value}>
              {activeDatasetManifest.digest.value.slice(0, 16)}…
            </strong>
          </div>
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
          <aside className="order-list-panel" aria-label="Parent orders">
            <div className="panel-header">
              <h2>Orders ({orders.length})</h2>
              <span className="kbd-hint">↑ / ↓ + Enter</span>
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
                    <div className="order-card-head">
                      <span className="order-friendly-title">{friendlyOrderLabel(ord.orderId)}</span>
                      <span className={`side-badge side-${ord.side.toLowerCase()}`}>{ord.side}</span>
                    </div>

                    <div className="order-card-sub mono">
                      <span>{ord.orderId}</span>
                      <span className={`status-pill status-${ord.executionStatus.toLowerCase()}`}>
                        {ord.executionStatus} · {ord.fillPercentage}%
                      </span>
                    </div>

                    <div className="order-card-metrics mono">
                      <span>
                        Avg {ord.fillAveragePrice ? `$${ord.fillAveragePrice}` : '—'}
                      </span>
                      <span
                        className={costToneClass(
                          ord.arrivalAllInCostBps ?? ord.arrivalPriceCostBps,
                        )}
                      >
                        {orderCardCostBadge(ord)}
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

          <section className="drilldown-pane" data-testid="drilldown-pane">
            {analysis && drilldown && (
              <>
                <div className="drilldown-header">
                  <div>
                    <div className="drilldown-title-row">
                      <h2>{friendlyOrderLabel(analysis.order.orderId)}</h2>
                      <span className="order-id-chip mono" data-testid="drilldown-order-id">
                        {analysis.order.orderId}
                      </span>
                      <span className={`side-badge side-${analysis.order.side.toLowerCase()}`}>
                        {analysis.order.side}
                      </span>
                      <span
                        className={`status-pill status-${analysis.executionStatus.toLowerCase()}`}
                        data-testid="execution-status-badge"
                      >
                        {analysis.executionStatus} ({analysis.fillPercentage}%)
                      </span>
                      {analysis.l2BookWalk.status === 'AVAILABLE' && (
                        <span className="l2-badge mono">
                          L2 Sweep: ${analysis.l2BookWalk.bookWalkVwapPrice} (
                          {formatSignedBps(analysis.l2BookWalk.actualVsBookWalkBps)} vs sweep)
                        </span>
                      )}
                    </div>
                    <p className="order-timestamps mono">
                      {analysis.venue} · {analysis.instrument.symbol} · Submitted{' '}
                      {formatClockMs(analysis.order.submissionTimeMs)} · Filled{' '}
                      {analysis.filledQuantity} / {analysis.submittedQuantity}{' '}
                      {analysis.instrument.baseAsset}
                      {analysis.executionWindowMs !== null
                        ? ` · Duration ${analysis.executionWindowMs} ms`
                        : ''}
                    </p>
                  </div>
                </div>

                {analysis.missingReasons.length > 0 && (
                  <div className="reasons-panel" data-testid="missing-reasons-panel" role="status">
                    {analysis.missingReasons.map((r, i) => (
                      <div
                        key={`${r.code}-${i}`}
                        className={`reason-row reason-${r.severity.toLowerCase()}`}
                      >
                        <span className="reason-code mono" data-testid={`reason-code-${r.code}`}>
                          {r.code}
                        </span>
                        <span>{r.message}</span>
                      </div>
                    ))}
                  </div>
                )}

                <TradeSummaryHero
                  analysis={analysis}
                  activeBenchmark={activeBenchmark}
                  onChangeBenchmark={setActiveBenchmark}
                />

                <ExecutionChart
                  submissionTimeMs={drilldown.timeline.submissionTimeMs}
                  lastFillTimeMs={drilldown.timeline.lastFillTimeMs}
                  quotes={drilldown.timeline.quotes}
                  trades={drilldown.timeline.trades}
                  fills={analysis.fills}
                  excludedLateQuotes={analysis.excludedLateQuotes}
                  arrivalMidpoint={analysis.arrivalQuote?.midpoint ?? null}
                  intervalVwap={analysis.intervalVwapBenchmark.benchmarkPriceExact}
                  l2BookWalk={analysis.l2BookWalk}
                  selectedFillId={selectedFillId}
                  onSelectFill={setSelectedFillId}
                />

                <div className="table-panel">
                  <div className="panel-header">
                    <div className="detail-tabs" role="tablist" aria-label="Drilldown evidence tabs">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={detailTab === 'FILLS'}
                        className={`tab-btn ${detailTab === 'FILLS' ? 'active' : ''}`}
                        onClick={() => setDetailTab('FILLS')}
                      >
                        Linked Fills ({analysis.fills.length})
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={detailTab === 'L2_DEPTH'}
                        data-testid="tab-l2-depth"
                        className={`tab-btn ${detailTab === 'L2_DEPTH' ? 'active' : ''}`}
                        onClick={() => setDetailTab('L2_DEPTH')}
                      >
                        L2 Book-Walk ({analysis.l2BookWalk.levelsConsumed})
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={detailTab === 'MARKET_DATA'}
                        className={`tab-btn ${detailTab === 'MARKET_DATA' ? 'active' : ''}`}
                        onClick={() => setDetailTab('MARKET_DATA')}
                      >
                        Market Quotes & Prints (
                        {drilldown.timeline.quotes.length + drilldown.timeline.trades.length})
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={detailTab === 'AUDIT_AND_MATH'}
                        className={`tab-btn ${detailTab === 'AUDIT_AND_MATH' ? 'active' : ''}`}
                        onClick={() => setDetailTab('AUDIT_AND_MATH')}
                      >
                        Causality, Conflicts & Formula
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={detailTab === 'BURST'}
                        className={`tab-btn ${detailTab === 'BURST' ? 'active' : ''}`}
                        onClick={() => setDetailTab('BURST')}
                      >
                        5k Burst Profiler
                      </button>
                    </div>
                  </div>

                  {detailTab === 'FILLS' && (
                    <div className="table-scroll" data-testid="fills-table-scroll">
                      <table className="data-table" data-testid="fills-table">
                        <thead>
                          <tr>
                            <th>Fill ID</th>
                            <th>Role</th>
                            <th>Timing</th>
                            <th>Qty ({analysis.instrument.baseAsset})</th>
                            <th>Fill Price</th>
                            <th>Market Bid / Ask at Fill</th>
                            <th>Quote Age</th>
                            <th>vs Arrival</th>
                            <th>vs Prev Mid</th>
                            <th>Fee / Rebate</th>
                          </tr>
                        </thead>
                        <tbody>
                          {analysis.fills.length === 0 ? (
                            <tr>
                              <td colSpan={10} className="empty-cell">
                                No fills executed for this parent order.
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
                                  <td>
                                    <span className="role-pill">{f.liquidityRole}</span>
                                  </td>
                                  <td className="mono">
                                    +{f.receiptTimeMs - analysis.order.submissionTimeMs} ms
                                  </td>
                                  <td className="mono">{f.quantity}</td>
                                  <td className="mono">${f.price}</td>
                                  <td className="mono">
                                    {f.prevailingQuote
                                      ? `$${f.prevailingQuote.bidPrice} / $${f.prevailingQuote.askPrice}`
                                      : 'Unavailable'}
                                  </td>
                                  <td className="mono">
                                    {f.prevailingQuote ? `${f.prevailingQuote.quoteAgeMs} ms` : '—'}
                                  </td>
                                  <td className={`mono ${costToneClass(f.slippageVsArrivalBps)}`}>
                                    {formatSignedBps(f.slippageVsArrivalBps)}
                                  </td>
                                  <td
                                    className={`mono ${costToneClass(f.slippageVsPrevailingMidBps)}`}
                                  >
                                    {formatSignedBps(f.slippageVsPrevailingMidBps)}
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
                  )}

                  {detailTab === 'L2_DEPTH' && (
                    <L2BookWalkPanel
                      l2BookWalk={analysis.l2BookWalk}
                      side={analysis.order.side}
                      baseAsset={analysis.instrument.baseAsset}
                      quoteCurrency={analysis.instrument.quoteCurrency}
                    />
                  )}

                  {detailTab === 'MARKET_DATA' && (
                    <div className="market-data-stack">
                      <h4 className="subtable-title">
                        Quotes ({drilldown.timeline.quotes.length} shown of{' '}
                        {drilldown.timeline.totalQuotesInDataset})
                      </h4>
                      <div className="table-scroll">
                        <table className="data-table">
                          <thead>
                            <tr>
                              <th>Quote ID</th>
                              <th>Window Phase</th>
                              <th>Event Δ</th>
                              <th>Receipt Δ</th>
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
                                <td className="mono">${q.bidPrice}</td>
                                <td className="mono">${q.askPrice}</td>
                                <td className="mono">${q.midpoint}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <h4 className="subtable-title">
                        Market Prints ({drilldown.timeline.trades.length} shown of{' '}
                        {drilldown.timeline.totalTradesInDataset})
                      </h4>
                      <div className="table-scroll">
                        <table className="data-table">
                          <thead>
                            <tr>
                              <th>Trade ID</th>
                              <th>Window Phase</th>
                              <th>Receipt Δ</th>
                              <th>Seq</th>
                              <th>Aggressor</th>
                              <th>Price</th>
                              <th>Qty</th>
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
                                <td className="mono">${t.price}</td>
                                <td className="mono">{t.quantity}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {detailTab === 'AUDIT_AND_MATH' && (
                    <div className="audit-details">
                      <div className="audit-block">
                        <h4>Exact Calculation & Benchmark Rules</h4>
                        <p className="mono audit-text">{analysis.benchmarkPolicy.costFormula}</p>
                        <p className="mono audit-text">{analysis.benchmarkPolicy.arrivalPolicy}</p>
                        <p className="mono audit-text">
                          {analysis.benchmarkPolicy.intervalVwapPolicy}
                        </p>
                        <p className="mono audit-text">{analysis.benchmarkPolicy.roundingPolicy}</p>
                      </div>

                      <div className="audit-block">
                        <h4>Data Quality & Causality Diagnostics</h4>
                        <p className="mono audit-text">
                          Duplicate Fills Ignored: {analysis.duplicateFillsIgnored} · Conflicting
                          Fill IDs: {analysis.conflictingFills.length} · Excluded Late Quotes:{' '}
                          {analysis.excludedLateQuotes.length} · Invalid Quotes Skipped:{' '}
                          {analysis.invalidQuotesSkipped}
                        </p>
                        {analysis.excludedLateQuotes.map((ex) => (
                          <div key={ex.quote.quoteId} className="mono audit-item">
                            Excluded Late Trap: {ex.quote.quoteId} (event {ex.eventTimeDeltaMs}ms,
                            receipt +{ex.receiptTimeDeltaMs}ms, mid ${ex.midpoint})
                          </div>
                        ))}
                        {analysis.conflictingFills.map((c) => (
                          <div key={c.venueFillId} className="mono audit-item">
                            Conflict {c.venueFillId}: differing [{c.differingFields.join(', ')}] —
                            existing ${c.existing.price} vs conflicting ${c.conflicting.price}
                          </div>
                        ))}
                      </div>

                      <div className="audit-block">
                        <h4>Manifest & Provenance JSON</h4>
                        <pre className="manifest-json mono">
                          {JSON.stringify(drilldown.manifest, null, 2)}
                        </pre>
                      </div>
                    </div>
                  )}

                  {detailTab === 'BURST' && (
                    <BurstProfiler datasetId={selectedDatasetId} />
                  )}
                </div>
              </>
            )}
          </section>
        </main>
      )}

      <CustomLogModal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onLoaded={(res) => setCustomSession(res)}
      />
    </div>
  );
}
