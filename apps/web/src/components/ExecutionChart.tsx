import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  LineType,
  createOptionsChart,
  createSeriesMarkers,
  type IChartApiBase,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
} from 'lightweight-charts';
import type { EvaluatedFill, ExcludedLateQuote, L2BookWalkAnalysis } from '@ew/domain';
import type { TimelineQuotePoint, TimelineTradePoint } from '../types';

interface ExecutionChartProps {
  readonly submissionTimeMs: number;
  readonly lastFillTimeMs: number | null;
  readonly quotes: readonly TimelineQuotePoint[];
  readonly trades: readonly TimelineTradePoint[];
  readonly fills: readonly EvaluatedFill[];
  readonly excludedLateQuotes: readonly ExcludedLateQuote[];
  readonly arrivalMidpoint: string | null;
  readonly intervalVwap: string | null;
  readonly l2BookWalk: L2BookWalkAnalysis;
  readonly selectedFillId: string | null;
  readonly onSelectFill: (venueFillId: string | null) => void;
}

interface CrosshairHud {
  readonly relMs: number;
  readonly ask?: string;
  readonly bid?: string;
  readonly volume?: string;
  readonly eventLabel?: string;
}

function makeStrictAscending<T extends { time: number }>(items: T[]): T[] {
  const sorted = items.slice().sort((a, b) => a.time - b.time);
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i]!.time <= sorted[i - 1]!.time) {
      sorted[i] = { ...sorted[i]!, time: Number((sorted[i - 1]!.time + 0.001).toFixed(4)) };
    }
  }
  return sorted;
}

function formatRelMs(ms: number): string {
  const rounded = Math.round(ms);
  return `${rounded >= 0 ? '+' : ''}${rounded} ms`;
}

export function ExecutionChart(props: ExecutionChartProps) {
  const {
    submissionTimeMs,
    lastFillTimeMs,
    quotes,
    trades,
    fills,
    excludedLateQuotes,
    arrivalMidpoint,
    intervalVwap,
    l2BookWalk,
    selectedFillId,
    onSelectFill,
  } = props;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApiBase<number> | null>(null);
  const anchorSeriesRef = useRef<ISeriesApi<'Line', number> | null>(null);
  const markersApiRef = useRef<ISeriesMarkersPluginApi<number> | null>(null);
  const onSelectFillRef = useRef(onSelectFill);
  onSelectFillRef.current = onSelectFill;

  const [showHypotheticalWalk, setShowHypotheticalWalk] = useState(false);
  const [hud, setHud] = useState<CrosshairHud | null>(null);

  const chartData = useMemo(() => {
    const activeQuotes = quotes.filter(
      (q) => q.phase === 'PRE_SUBMIT' || q.phase === 'EXECUTION',
    );
    const postQuotes = quotes.filter((q) => q.phase === 'POST_TRADE');

    const askPoints = makeStrictAscending(
      activeQuotes.map((q) => ({
        time: q.receiptTimeMs - submissionTimeMs,
        value: Number(q.askPrice),
      })),
    );
    const bidPoints = makeStrictAscending(
      activeQuotes.map((q) => ({
        time: q.receiptTimeMs - submissionTimeMs,
        value: Number(q.bidPrice),
      })),
    );

    const postBridge =
      activeQuotes.length > 0 && postQuotes.length > 0
        ? [activeQuotes[activeQuotes.length - 1]!, ...postQuotes]
        : postQuotes;

    const postMidPoints = makeStrictAscending(
      postBridge.map((q) => ({
        time: q.receiptTimeMs - submissionTimeMs,
        value: Number(q.midpoint),
      })),
    );

    const hypoPoints = makeStrictAscending(
      quotes
        .filter((q) => q.phase !== 'EXCLUDED_LATE')
        .map((q) => ({
          time: q.receiptTimeMs - submissionTimeMs,
          value: Number(q.midpoint),
        })),
    );

    // Anchor timeline covering every event timestamp for exact marker placement + crosshair HUD
    const rawAnchorTimes: Array<{ time: number; value: number }> = [];
    for (const q of quotes) {
      rawAnchorTimes.push({
        time: q.receiptTimeMs - submissionTimeMs,
        value: Number(q.midpoint),
      });
    }
    for (const t of trades) {
      rawAnchorTimes.push({
        time: t.receiptTimeMs - submissionTimeMs,
        value: Number(t.price),
      });
    }
    for (const f of fills) {
      rawAnchorTimes.push({
        time: f.receiptTimeMs - submissionTimeMs,
        value: Number(f.price),
      });
    }
    if (rawAnchorTimes.length === 0) {
      rawAnchorTimes.push({ time: 0, value: Number(arrivalMidpoint ?? 100) });
    }

    // Deduplicate identical millisecond timestamps in anchor series (keeping first value)
    const byTime = new Map<number, number>();
    for (const pt of rawAnchorTimes) {
      if (!byTime.has(pt.time)) {
        byTime.set(pt.time, pt.value);
      }
    }
    const anchorPoints = Array.from(byTime.entries())
      .map(([time, value]) => ({ time, value }))
      .sort((a, b) => a.time - b.time);

    // Synchronized volume histogram aggregated per millisecond bucket (prevents duplicate ticks)
    const volByMs = new Map<number, { time: number; value: number; color: string }>();
    for (const tr of trades) {
      const t = tr.receiptTimeMs - submissionTimeMs;
      const prev = volByMs.get(t);
      const qty = Number(tr.quantity);
      const color =
        tr.phase === 'EXECUTION'
          ? 'rgba(167, 139, 250, 0.78)'
          : 'rgba(100, 116, 139, 0.35)';
      volByMs.set(t, {
        time: t,
        value: (prev?.value ?? 0) + qty,
        color: prev?.color.startsWith('#') ? prev.color : color,
      });
    }
    for (const f of fills) {
      const t = f.receiptTimeMs - submissionTimeMs;
      const prev = volByMs.get(t);
      volByMs.set(t, {
        time: t,
        value: (prev?.value ?? 0) + Number(f.quantity),
        color: f.side === 'BUY' ? '#38bdf8' : '#fb7185',
      });
    }
    const volumePoints = Array.from(volByMs.values()).sort((a, b) => a.time - b.time);

    // Map timestamps to fill IDs for click-to-highlight
    const fillLookup = fills.map((f) => ({
      fill: f,
      relMs: f.receiptTimeMs - submissionTimeMs,
    }));

    return {
      askPoints,
      bidPoints,
      postMidPoints,
      hypoPoints,
      anchorPoints,
      volumePoints,
      fillLookup,
    };
  }, [quotes, trades, fills, submissionTimeMs, arrivalMidpoint]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const chart = createOptionsChart(container, {
      autoSize: true,
      height: 390,
      layout: {
        background: { type: ColorType.Solid, color: '#0f1117' },
        textColor: '#94a3b8',
        fontFamily: "'JetBrains Mono', ui-monospace, monospace",
        fontSize: 11,
        panes: {
          separatorColor: 'rgba(255, 255, 255, 0.08)',
          separatorHoverColor: 'rgba(56, 189, 248, 0.45)',
          enableResize: true,
        },
      },
      grid: {
        vertLines: { color: 'rgba(255, 255, 255, 0.04)' },
        horzLines: { color: 'rgba(255, 255, 255, 0.05)' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: 'rgba(56, 189, 248, 0.5)',
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: '#1e293b',
        },
        horzLine: {
          color: 'rgba(148, 163, 184, 0.35)',
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: '#1e293b',
        },
      },
      localization: {
        precision: 0,
        timeFormatter: (t: number) => formatRelMs(t),
      },
      rightPriceScale: {
        borderColor: 'rgba(255, 255, 255, 0.1)',
        scaleMargins: { top: 0.12, bottom: 0.12 },
      },
      timeScale: {
        borderColor: 'rgba(255, 255, 255, 0.1)',
        rightOffset: 3,
        barSpacing: 26,
        minBarSpacing: 2,
        fixLeftEdge: false,
      },
      handleScale: {
        mouseWheel: true,
        pinch: true,
        axisPressedMouseMove: true,
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: false,
      },
    });

    chartRef.current = chart;

    // Pane 0: Anchor series for markers & reference lines
    const anchorSeries = chart.addSeries(LineSeries, {
      color: 'rgba(0,0,0,0)',
      lineWidth: 1,
      lineVisible: false,
      pointMarkersVisible: false,
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
    });
    anchorSeries.setData(chartData.anchorPoints);
    anchorSeriesRef.current = anchorSeries;

    if (arrivalMidpoint !== null) {
      anchorSeries.createPriceLine({
        price: Number(arrivalMidpoint),
        color: '#38bdf8',
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'Arrival Mid',
      });
    }

    if (intervalVwap !== null) {
      anchorSeries.createPriceLine({
        price: Number(intervalVwap),
        color: '#a78bfa',
        lineWidth: 2,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: true,
        title: 'Market VWAP',
      });
    }

    if (showHypotheticalWalk && l2BookWalk.status === 'AVAILABLE' && l2BookWalk.bookWalkVwapPrice) {
      anchorSeries.createPriceLine({
        price: Number(l2BookWalk.bookWalkVwapPrice),
        color: '#fbbf24',
        lineWidth: 2,
        lineStyle: LineStyle.LargeDashed,
        axisLabelVisible: true,
        title: 'L2 Book-Walk',
      });
    }

    // Active Ask & Bid step series
    const askSeries = chart.addSeries(LineSeries, {
      color: '#f43f5e',
      lineWidth: 2,
      lineType: LineType.WithSteps,
      lastValueVisible: false,
      priceLineVisible: false,
      title: 'Ask',
    });
    askSeries.setData(chartData.askPoints);

    const bidSeries = chart.addSeries(LineSeries, {
      color: '#10b981',
      lineWidth: 2,
      lineType: LineType.WithSteps,
      lastValueVisible: false,
      priceLineVisible: false,
      title: 'Bid',
    });
    bidSeries.setData(chartData.bidPoints);

    // Distinct Post-Trade drift series
    if (chartData.postMidPoints.length > 0) {
      const postSeries = chart.addSeries(LineSeries, {
        color: '#64748b',
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        lineType: LineType.WithSteps,
        lastValueVisible: false,
        priceLineVisible: false,
        title: 'Post-Trade',
      });
      postSeries.setData(chartData.postMidPoints);
    }

    // Optional Hypothetical Midpoint Walk series
    if (showHypotheticalWalk && chartData.hypoPoints.length > 0) {
      const hypoSeries = chart.addSeries(LineSeries, {
        color: '#fbbf24',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        lineType: LineType.WithSteps,
        lastValueVisible: false,
        priceLineVisible: false,
        title: 'Hypo Mid',
      });
      hypoSeries.setData(chartData.hypoPoints);
    }

    // Markers plugin for fills, market prints, and excluded late traps
    const markersApi = createSeriesMarkers(anchorSeries, []);
    markersApiRef.current = markersApi;

    // Pane 1: Synchronized Volume Histogram
    const volSeries = chart.addSeries(
      HistogramSeries,
      {
        priceFormat: { type: 'volume' },
        lastValueVisible: false,
        priceLineVisible: false,
        title: 'Size',
      },
      1,
    );
    volSeries.setData(chartData.volumePoints);

    const panes = chart.panes();
    if (panes[0] && panes[1]) {
      panes[0].setStretchFactor(0.72);
      panes[1].setStretchFactor(0.28);
    }

    chart.timeScale().fitContent();

    chart.subscribeCrosshairMove((param) => {
      if (param.time === undefined) {
        setHud(null);
        return;
      }
      const relMs = Number(param.time);
      const askData = param.seriesData.get(askSeries) as { value?: number } | undefined;
      const bidData = param.seriesData.get(bidSeries) as { value?: number } | undefined;
      const volData = param.seriesData.get(volSeries) as { value?: number } | undefined;

      const matchingFill = chartData.fillLookup.find((f) => Math.abs(f.relMs - relMs) < 1);
      const matchingTrap = excludedLateQuotes.find(
        (ex) => Math.abs(ex.quote.receiptTimeMs - submissionTimeMs - relMs) < 1,
      );

      setHud({
        relMs,
        ...(askData?.value !== undefined ? { ask: askData.value.toFixed(2) } : {}),
        ...(bidData?.value !== undefined ? { bid: bidData.value.toFixed(2) } : {}),
        ...(volData?.value !== undefined ? { volume: volData.value.toFixed(4) } : {}),
        ...(matchingFill
          ? {
              eventLabel: `Fill ${matchingFill.fill.venueFillId}: ${matchingFill.fill.quantity} @ $${matchingFill.fill.price}`,
            }
          : matchingTrap
            ? {
                eventLabel: `Excluded Late Trap ${matchingTrap.quote.quoteId} (arrived +${matchingTrap.receiptTimeDeltaMs}ms)`,
              }
            : Math.abs(relMs) < 1
              ? { eventLabel: 'Order Submit (t=0)' }
              : {}),
      });
    });

    chart.subscribeClick((param) => {
      if (param.time === undefined) return;
      const clickedMs = Number(param.time);
      let closest: { id: string; dist: number } | null = null;
      for (const item of chartData.fillLookup) {
        const d = Math.abs(item.relMs - clickedMs);
        if (d <= 8 && (!closest || d < closest.dist)) {
          closest = { id: item.fill.venueFillId, dist: d };
        }
      }
      if (closest) {
        onSelectFillRef.current(closest.id);
      }
    });

    return () => {
      markersApiRef.current = null;
      anchorSeriesRef.current = null;
      chartRef.current = null;
      chart.remove();
    };
  }, [
    chartData,
    arrivalMidpoint,
    intervalVwap,
    l2BookWalk,
    showHypotheticalWalk,
    excludedLateQuotes,
    submissionTimeMs,
  ]);

  // Update markers dynamically when selectedFillId changes without recreating the chart
  useEffect(() => {
    const api = markersApiRef.current;
    if (!api) return;

    const markers: SeriesMarker<number>[] = [];

    for (const tr of trades) {
      markers.push({
        time: tr.receiptTimeMs - submissionTimeMs,
        position: 'atPriceMiddle',
        price: Number(tr.price),
        shape: 'square',
        color: tr.phase === 'EXECUTION' ? '#a78bfa' : '#64748b',
        size: tr.phase === 'EXECUTION' ? 0.9 : 0.6,
        id: tr.tradeId,
      });
    }

    for (const ex of excludedLateQuotes) {
      markers.push({
        time: ex.quote.receiptTimeMs - submissionTimeMs,
        position: 'atPriceTop',
        price: Number(ex.midpoint),
        shape: 'arrowDown',
        color: '#f43f5e',
        size: 1.5,
        text: 'LATE TRAP',
        id: ex.quote.quoteId,
      });
    }

    for (const fill of fills) {
      const isSelected = selectedFillId === fill.venueFillId;
      markers.push({
        time: fill.receiptTimeMs - submissionTimeMs,
        position: 'atPriceMiddle',
        price: Number(fill.price),
        shape: 'circle',
        color: isSelected ? '#fde047' : fill.side === 'BUY' ? '#38bdf8' : '#fb7185',
        size: isSelected ? 2.2 : 1.5,
        text: `${fill.quantity} @ ${fill.price}`,
        id: fill.venueFillId,
      });
    }

    // Also pin Submit t=0 on anchor if t=0 exists
    const hasSubmitAnchor = chartData.anchorPoints.some((p) => p.time === 0);
    if (hasSubmitAnchor && arrivalMidpoint !== null) {
      markers.push({
        time: 0,
        position: 'atPriceBottom',
        price: Number(arrivalMidpoint),
        shape: 'arrowUp',
        color: '#38bdf8',
        size: 1.1,
        text: 'SUBMIT',
      });
    }

    markers.sort((a, b) => a.time - b.time);
    api.setMarkers(markers);
  }, [
    selectedFillId,
    fills,
    trades,
    excludedLateQuotes,
    submissionTimeMs,
    chartData.anchorPoints,
    arrivalMidpoint,
  ]);

  return (
    <div className="chart-panel" data-testid="execution-chart-panel">
      <div className="chart-header-row">
        <div>
          <h3>Interactive Price & Volume Terminal (TradingView Lightweight Charts)</h3>
          <p className="muted-hint mono" data-testid="chart-crosshair-hud">
            {hud
              ? `t = ${formatRelMs(hud.relMs)}${hud.bid ? ` · Bid $${hud.bid}` : ''}${hud.ask ? ` / Ask $${hud.ask}` : ''}${hud.volume ? ` · Size ${hud.volume}` : ''}${hud.eventLabel ? ` · ${hud.eventLabel}` : ''}`
              : 'Drag to pan · Scroll to zoom · Synchronized crosshair across price & size panes'}
          </p>
        </div>

        <div className="chart-actions">
          <button
            type="button"
            className={`toggle-pill ${showHypotheticalWalk ? 'active' : ''}`}
            onClick={() => setShowHypotheticalWalk((v) => !v)}
          >
            <span className="toggle-dot" />
            Hypothetical Walk / L2
          </button>
          <button
            type="button"
            className="reset-zoom-btn"
            onClick={() => chartRef.current?.timeScale().fitContent()}
          >
            Reset Zoom
          </button>
        </div>
      </div>

      <div className="chart-legend">
        <span className="legend-item">
          <span className="swatch swatch-fill" /> Actual Fills
        </span>
        <span className="legend-item">
          <span className="swatch swatch-bidask" /> Prevailing Bid / Ask
        </span>
        <span className="legend-item">
          <span className="swatch swatch-arrival" /> Arrival Midpoint
        </span>
        <span className="legend-item">
          <span className="swatch swatch-vwap" /> Market VWAP
        </span>
        <span className="legend-item">
          <span className="swatch swatch-print" /> Market Prints & Size
        </span>
        <span className="legend-item">
          <span className="swatch swatch-post" /> Post-Trade (Dashed)
        </span>
        {excludedLateQuotes.length > 0 && (
          <span className="legend-item">
            <span className="swatch swatch-trap" /> Excluded Late Trap
          </span>
        )}
      </div>

      <div ref={containerRef} className="lw-chart-container" />

      {fills.length > 0 && (
        <div className="fill-pins-strip">
          <span className="fill-pins-label">Plotted Fills (click to inspect):</span>
          {fills.map((f) => {
            const isSelected = selectedFillId === f.venueFillId;
            return (
              <button
                key={f.venueFillId}
                type="button"
                data-testid={`chart-fill-${f.venueFillId}`}
                className={`fill-pin-btn mono ${isSelected ? 'active' : ''}`}
                onClick={() => {
                  const next = isSelected ? null : f.venueFillId;
                  onSelectFill(next);
                  if (next && anchorSeriesRef.current && chartRef.current) {
                    chartRef.current.setCrosshairPosition(
                      Number(f.price),
                      f.receiptTimeMs - submissionTimeMs,
                      anchorSeriesRef.current,
                    );
                  }
                }}
              >
                {f.venueFillId}: {f.quantity} @ ${f.price} (+
                {f.receiptTimeMs - submissionTimeMs}ms)
              </button>
            );
          })}
          {lastFillTimeMs !== null && (
            <span className="muted-hint mono">
              Exec window: 0 → +{lastFillTimeMs - submissionTimeMs}ms
            </span>
          )}
        </div>
      )}
    </div>
  );
}
