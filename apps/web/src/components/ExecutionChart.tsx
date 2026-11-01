import { useMemo, useState } from 'react';
import type { EvaluatedFill, ExcludedLateQuote } from '@ew/domain';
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
  readonly selectedFillId: string | null;
  readonly onSelectFill: (venueFillId: string | null) => void;
}

const WIDTH = 920;
const HEIGHT = 330;
const PAD = { top: 34, right: 24, bottom: 38, left: 64 };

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
    selectedFillId,
    onSelectFill,
  } = props;

  const [showHypotheticalWalk, setShowHypotheticalWalk] = useState(false);
  const [hoveredInfo, setHoveredInfo] = useState<string | null>(null);

  const layout = useMemo(() => {
    const allTimes: number[] = [submissionTimeMs];
    if (lastFillTimeMs !== null) allTimes.push(lastFillTimeMs);
    for (const q of quotes) allTimes.push(q.receiptTimeMs);
    for (const t of trades) allTimes.push(t.receiptTimeMs);
    for (const f of fills) allTimes.push(f.receiptTimeMs);

    const rawMinT = Math.min(...allTimes);
    const rawMaxT = Math.max(...allTimes);
    const spanT = Math.max(20, rawMaxT - rawMinT);
    const minT = rawMinT - Math.round(spanT * 0.06);
    const maxT = rawMaxT + Math.round(spanT * 0.06);

    const allPrices: number[] = [];
    for (const q of quotes) {
      allPrices.push(Number(q.bidPrice), Number(q.askPrice));
    }
    for (const t of trades) allPrices.push(Number(t.price));
    for (const f of fills) allPrices.push(Number(f.price));
    if (arrivalMidpoint !== null) allPrices.push(Number(arrivalMidpoint));
    if (intervalVwap !== null) allPrices.push(Number(intervalVwap));
    if (allPrices.length === 0) allPrices.push(99, 101);

    const rawMinP = Math.min(...allPrices);
    const rawMaxP = Math.max(...allPrices);
    const spanP = Math.max(0.4, rawMaxP - rawMinP);
    const minP = rawMinP - spanP * 0.16;
    const maxP = rawMaxP + spanP * 0.16;

    const plotW = WIDTH - PAD.left - PAD.right;
    const plotH = HEIGHT - PAD.top - PAD.bottom;

    const xOf = (t: number) => PAD.left + ((t - minT) / (maxT - minT)) * plotW;
    const yOf = (p: number) => PAD.top + (1 - (p - minP) / (maxP - minP)) * plotH;

    const activeQuotes = quotes.filter(
      (q) => q.phase === 'PRE_SUBMIT' || q.phase === 'EXECUTION',
    );
    const postTradeQuotes = quotes.filter((q) => q.phase === 'POST_TRADE');

    const buildStepPath = (
      pts: readonly TimelineQuotePoint[],
      field: 'bidPrice' | 'askPrice' | 'midpoint',
    ) => {
      if (pts.length === 0) return '';
      const segments: string[] = [];
      pts.forEach((pt, idx) => {
        const x = xOf(pt.receiptTimeMs).toFixed(1);
        const y = yOf(Number(pt[field])).toFixed(1);
        if (idx === 0) {
          segments.push(`M ${x} ${y}`);
        } else {
          const prevY = yOf(Number(pts[idx - 1]![field])).toFixed(1);
          segments.push(`L ${x} ${prevY} L ${x} ${y}`);
        }
      });
      return segments.join(' ');
    };

    // Build closed polygon path between ask (top) and bid (bottom) for spread ribbon
    const buildSpreadRibbon = (pts: readonly TimelineQuotePoint[]) => {
      if (pts.length < 2) return '';
      const topPts: Array<[string, string]> = [];
      const botPts: Array<[string, string]> = [];
      pts.forEach((pt, idx) => {
        const x = xOf(pt.receiptTimeMs).toFixed(1);
        const ya = yOf(Number(pt.askPrice)).toFixed(1);
        const yb = yOf(Number(pt.bidPrice)).toFixed(1);
        if (idx > 0) {
          const prevYa = yOf(Number(pts[idx - 1]!.askPrice)).toFixed(1);
          const prevYb = yOf(Number(pts[idx - 1]!.bidPrice)).toFixed(1);
          topPts.push([x, prevYa]);
          botPts.push([x, prevYb]);
        }
        topPts.push([x, ya]);
        botPts.push([x, yb]);
      });
      const forward = topPts
        .map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${x} ${y}`)
        .join(' ');
      const backward = botPts
        .reverse()
        .map(([x, y]) => `L ${x} ${y}`)
        .join(' ');
      return `${forward} ${backward} Z`;
    };

    const yTicks: number[] = [];
    for (let i = 0; i <= 4; i += 1) {
      yTicks.push(minP + ((maxP - minP) * i) / 4);
    }

    const xTicks: number[] = [];
    for (let i = 0; i <= 4; i += 1) {
      xTicks.push(Math.round(minT + ((maxT - minT) * i) / 4));
    }

    const postCombined =
      activeQuotes.length > 0 && postTradeQuotes.length > 0
        ? [activeQuotes[activeQuotes.length - 1]!, ...postTradeQuotes]
        : postTradeQuotes;

    return {
      plotW,
      plotH,
      xOf,
      yOf,
      spreadRibbonPath: buildSpreadRibbon(activeQuotes),
      activeBidPath: buildStepPath(activeQuotes, 'bidPrice'),
      activeAskPath: buildStepPath(activeQuotes, 'askPrice'),
      postBidPath: buildStepPath(postCombined, 'bidPrice'),
      postAskPath: buildStepPath(postCombined, 'askPrice'),
      hypotheticalMidPath: buildStepPath(
        quotes.filter((q) => q.phase !== 'EXCLUDED_LATE'),
        'midpoint',
      ),
      yTicks,
      xTicks,
    };
  }, [submissionTimeMs, lastFillTimeMs, quotes, trades, fills, arrivalMidpoint, intervalVwap]);

  const submitX = layout.xOf(submissionTimeMs);
  const lastFillX = lastFillTimeMs !== null ? layout.xOf(lastFillTimeMs) : null;
  const plotRight = WIDTH - PAD.right;
  const plotBottom = HEIGHT - PAD.bottom;

  return (
    <div className="chart-panel" data-testid="execution-chart-panel">
      <div className="chart-header-row">
        <div>
          <h3>Price Timeline & Execution Window</h3>
          <p className="muted-hint">
            {hoveredInfo ??
              'Click any fill dot to inspect its prevailing bid/ask row below. Post-trade drift is shaded separately.'}
          </p>
        </div>

        <button
          type="button"
          className={`toggle-pill ${showHypotheticalWalk ? 'active' : ''}`}
          onClick={() => setShowHypotheticalWalk((v) => !v)}
        >
          <span className="toggle-dot" />
          Hypothetical Mid Walk (Non-Fill)
        </button>
      </div>

      <div className="chart-legend">
        <span className="legend-item">
          <span className="swatch swatch-fill" /> Actual Fills
        </span>
        <span className="legend-item">
          <span className="swatch swatch-bidask" /> Market Bid / Ask Spread
        </span>
        <span className="legend-item">
          <span className="swatch swatch-arrival" /> Arrival Midpoint
        </span>
        <span className="legend-item">
          <span className="swatch swatch-vwap" /> Interval VWAP
        </span>
        <span className="legend-item">
          <span className="swatch swatch-print" /> Market Prints
        </span>
        <span className="legend-item">
          <span className="swatch swatch-post" /> Post-Trade (Excluded)
        </span>
        {excludedLateQuotes.length > 0 && (
          <span className="legend-item">
            <span className="swatch swatch-trap" /> Excluded Late Trap
          </span>
        )}
      </div>

      <div className="chart-svg-wrap">
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          className="execution-svg"
          role="img"
          aria-label="Execution timeline comparing actual fills, prevailing bid/ask, benchmarks, and post-trade movements"
        >
          <defs>
            <pattern
              id="postTradeHatch"
              width="8"
              height="8"
              patternTransform="rotate(45 0 0)"
              patternUnits="userSpaceOnUse"
            >
              <line
                x1="0"
                y1="0"
                x2="0"
                y2="8"
                stroke="rgba(245, 158, 11, 0.12)"
                strokeWidth="2"
              />
            </pattern>
            <linearGradient id="execBandGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="rgba(56, 189, 248, 0.10)" />
              <stop offset="100%" stopColor="rgba(56, 189, 248, 0.02)" />
            </linearGradient>
          </defs>

          {/* Phase bands */}
          <rect
            x={PAD.left}
            y={PAD.top}
            width={Math.max(0, submitX - PAD.left)}
            height={layout.plotH}
            fill="rgba(255, 255, 255, 0.015)"
          />
          {lastFillX !== null ? (
            <>
              <rect
                x={submitX}
                y={PAD.top}
                width={Math.max(0, lastFillX - submitX)}
                height={layout.plotH}
                fill="url(#execBandGrad)"
              />
              <rect
                x={lastFillX}
                y={PAD.top}
                width={Math.max(0, plotRight - lastFillX)}
                height={layout.plotH}
                fill="url(#postTradeHatch)"
              />
              <text
                x={plotRight - 10}
                y={PAD.top - 10}
                textAnchor="end"
                className="chart-phase-label chart-phase-post"
              >
                POST-TRADE (EXCLUDED)
              </text>
            </>
          ) : (
            <rect
              x={submitX}
              y={PAD.top}
              width={Math.max(0, plotRight - submitX)}
              height={layout.plotH}
              fill="url(#postTradeHatch)"
            />
          )}

          {/* Gridlines */}
          {layout.yTicks.map((val, idx) => {
            const y = layout.yOf(val);
            return (
              <g key={`y-${idx}`}>
                <line
                  x1={PAD.left}
                  x2={plotRight}
                  y1={y}
                  y2={y}
                  stroke="rgba(255, 255, 255, 0.06)"
                />
                <text x={PAD.left - 10} y={y + 4} textAnchor="end" className="chart-axis-text">
                  {val.toFixed(2)}
                </text>
              </g>
            );
          })}

          {layout.xTicks.map((t, idx) => {
            const x = layout.xOf(t);
            const delta = t - submissionTimeMs;
            const label = delta >= 0 ? `+${delta}ms` : `${delta}ms`;
            return (
              <g key={`x-${idx}`}>
                <line
                  x1={x}
                  x2={x}
                  y1={PAD.top}
                  y2={plotBottom}
                  stroke="rgba(255, 255, 255, 0.04)"
                />
                <text x={x} y={plotBottom + 20} textAnchor="middle" className="chart-axis-text">
                  {label}
                </text>
              </g>
            );
          })}

          {/* Submit marker */}
          <line
            x1={submitX}
            x2={submitX}
            y1={PAD.top}
            y2={plotBottom}
            stroke="#38bdf8"
            strokeWidth="1.5"
            strokeDasharray="4 3"
          />
          <text
            x={Math.max(PAD.left + 44, Math.min(plotRight - 180, submitX))}
            y={PAD.top - 10}
            textAnchor="middle"
            className="chart-phase-label chart-phase-submit"
          >
            SUBMIT (t=0)
          </text>

          {/* Last fill boundary */}
          {lastFillX !== null && (
            <line
              x1={lastFillX}
              x2={lastFillX}
              y1={PAD.top}
              y2={plotBottom}
              stroke="rgba(245, 158, 11, 0.7)"
              strokeWidth="1.2"
              strokeDasharray="3 3"
            />
          )}

          {/* Spread ribbon */}
          {layout.spreadRibbonPath && (
            <path d={layout.spreadRibbonPath} fill="rgba(16, 185, 129, 0.09)" stroke="none" />
          )}

          {/* Active Bid / Ask */}
          {layout.activeBidPath && (
            <path
              d={layout.activeBidPath}
              fill="none"
              stroke="#10b981"
              strokeWidth="1.8"
              opacity="0.9"
            />
          )}
          {layout.activeAskPath && (
            <path
              d={layout.activeAskPath}
              fill="none"
              stroke="#f43f5e"
              strokeWidth="1.8"
              opacity="0.9"
            />
          )}

          {/* Post-trade Bid / Ask */}
          {layout.postBidPath && (
            <path
              d={layout.postBidPath}
              fill="none"
              stroke="#64748b"
              strokeWidth="1.4"
              strokeDasharray="5 4"
            />
          )}
          {layout.postAskPath && (
            <path
              d={layout.postAskPath}
              fill="none"
              stroke="#64748b"
              strokeWidth="1.4"
              strokeDasharray="5 4"
            />
          )}

          {/* Optional Hypothetical Mid Walk */}
          {showHypotheticalWalk && layout.hypotheticalMidPath && (
            <path
              d={layout.hypotheticalMidPath}
              fill="none"
              stroke="#fbbf24"
              strokeWidth="1.5"
              strokeDasharray="2 3"
            />
          )}

          {/* Arrival Midpoint */}
          {arrivalMidpoint !== null && (
            <line
              x1={PAD.left}
              x2={plotRight}
              y1={layout.yOf(Number(arrivalMidpoint))}
              y2={layout.yOf(Number(arrivalMidpoint))}
              stroke="#38bdf8"
              strokeWidth="1.6"
              strokeDasharray="6 4"
            />
          )}

          {/* Interval VWAP */}
          {intervalVwap !== null && lastFillX !== null && (
            <line
              x1={submitX}
              x2={lastFillX}
              y1={layout.yOf(Number(intervalVwap))}
              y2={layout.yOf(Number(intervalVwap))}
              stroke="#a78bfa"
              strokeWidth="2.2"
              strokeDasharray="2 3"
            />
          )}

          {/* Market Prints */}
          {trades.map((tr) => {
            const cx = layout.xOf(tr.receiptTimeMs);
            const cy = layout.yOf(Number(tr.price));
            const isExec = tr.phase === 'EXECUTION';
            return (
              <circle
                key={tr.tradeId}
                cx={cx}
                cy={cy}
                r={isExec ? 4.8 : 3.5}
                fill={isExec ? 'rgba(167, 139, 250, 0.2)' : 'transparent'}
                stroke={isExec ? '#a78bfa' : '#64748b'}
                strokeWidth={isExec ? 2 : 1.3}
                onMouseEnter={() =>
                  setHoveredInfo(
                    `Market Print ${tr.tradeId}: ${tr.quantity} @ $${tr.price} (${tr.phase})`,
                  )
                }
                onMouseLeave={() => setHoveredInfo(null)}
              />
            );
          })}

          {/* Excluded Late Trap Quotes */}
          {excludedLateQuotes.map((ex) => {
            const cx = layout.xOf(ex.quote.receiptTimeMs);
            const cy = layout.yOf(Number(ex.midpoint));
            return (
              <g
                key={ex.quote.quoteId}
                transform={`translate(${cx}, ${cy})`}
                onMouseEnter={() =>
                  setHoveredInfo(
                    `EXCLUDED LATE TRAP ${ex.quote.quoteId}: event=${ex.eventTimeDeltaMs}ms, arrived=+${ex.receiptTimeDeltaMs}ms, mid=$${ex.midpoint}`,
                  )
                }
                onMouseLeave={() => setHoveredInfo(null)}
              >
                <polygon
                  points="0,-8 8,0 0,8 -8,0"
                  fill="rgba(244, 63, 94, 0.25)"
                  stroke="#f43f5e"
                  strokeWidth="2"
                />
              </g>
            );
          })}

          {/* Actual Fills */}
          {fills.map((fill) => {
            const cx = layout.xOf(fill.receiptTimeMs);
            const cy = layout.yOf(Number(fill.price));
            const isSelected = selectedFillId === fill.venueFillId;
            return (
              <g
                key={fill.venueFillId}
                className="chart-fill-marker"
                data-testid={`chart-fill-${fill.venueFillId}`}
                onClick={() => onSelectFill(isSelected ? null : fill.venueFillId)}
                onMouseEnter={() =>
                  setHoveredInfo(
                    `Fill ${fill.venueFillId}: ${fill.side} ${fill.quantity} @ $${fill.price} (fee ${fill.feeAmount} ${fill.feeCurrency})`,
                  )
                }
                onMouseLeave={() => setHoveredInfo(null)}
              >
                <circle
                  cx={cx}
                  cy={cy}
                  r={isSelected ? 14 : 10}
                  fill={
                    fill.side === 'BUY'
                      ? 'rgba(56, 189, 248, 0.18)'
                      : 'rgba(244, 63, 94, 0.18)'
                  }
                  stroke={isSelected ? '#38bdf8' : 'none'}
                  strokeWidth="2"
                />
                <circle
                  cx={cx}
                  cy={cy}
                  r={6.5}
                  fill={fill.side === 'BUY' ? '#38bdf8' : '#fb7185'}
                  stroke="#090a0f"
                  strokeWidth="2"
                />
              </g>
            );
          })}

          <rect
            x={PAD.left}
            y={PAD.top}
            width={layout.plotW}
            height={layout.plotH}
            fill="none"
            stroke="rgba(255, 255, 255, 0.12)"
            rx="4"
          />
        </svg>
      </div>
    </div>
  );
}
