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

const WIDTH = 880;
const HEIGHT = 340;
const PAD = { top: 28, right: 24, bottom: 42, left: 66 };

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

  const [showHypotheticalWalk, setShowHypotheticalWalk] = useState(true);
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
    const minT = rawMinT - Math.round(spanT * 0.05);
    const maxT = rawMaxT + Math.round(spanT * 0.05);

    const allPrices: number[] = [];
    for (const q of quotes) {
      allPrices.push(Number(q.bidPrice), Number(q.askPrice));
    }
    for (const t of trades) allPrices.push(Number(t.price));
    for (const f of fills) allPrices.push(Number(f.price));
    if (arrivalMidpoint !== null) allPrices.push(Number(arrivalMidpoint));
    if (intervalVwap !== null) allPrices.push(Number(intervalVwap));

    if (allPrices.length === 0) {
      allPrices.push(99, 101);
    }
    const rawMinP = Math.min(...allPrices);
    const rawMaxP = Math.max(...allPrices);
    const spanP = Math.max(0.4, rawMaxP - rawMinP);
    const minP = rawMinP - spanP * 0.14;
    const maxP = rawMaxP + spanP * 0.14;

    const plotW = WIDTH - PAD.left - PAD.right;
    const plotH = HEIGHT - PAD.top - PAD.bottom;

    const xOf = (t: number) => PAD.left + ((t - minT) / (maxT - minT)) * plotW;
    const yOf = (p: number) => PAD.top + (1 - (p - minP) / (maxP - minP)) * plotH;

    // Split quotes into main (pre-submit + execution) vs post-trade (excluding excluded-late)
    const activeQuotes = quotes.filter(
      (q) => q.phase === 'PRE_SUBMIT' || q.phase === 'EXECUTION',
    );
    const postTradeQuotes = quotes.filter((q) => q.phase === 'POST_TRADE');

    const buildStepPath = (pts: readonly TimelineQuotePoint[], field: 'bidPrice' | 'askPrice' | 'midpoint') => {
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

    const yTicks: number[] = [];
    for (let i = 0; i <= 4; i += 1) {
      yTicks.push(minP + ((maxP - minP) * i) / 4);
    }

    const xTicks: number[] = [];
    for (let i = 0; i <= 4; i += 1) {
      xTicks.push(Math.round(minT + ((maxT - minT) * i) / 4));
    }

    return {
      minT,
      maxT,
      minP,
      maxP,
      plotW,
      plotH,
      xOf,
      yOf,
      activeQuotes,
      postTradeQuotes,
      activeBidPath: buildStepPath(activeQuotes, 'bidPrice'),
      activeAskPath: buildStepPath(activeQuotes, 'askPrice'),
      postBidPath: buildStepPath(
        activeQuotes.length > 0 && postTradeQuotes.length > 0
          ? [activeQuotes[activeQuotes.length - 1]!, ...postTradeQuotes]
          : postTradeQuotes,
        'bidPrice',
      ),
      postAskPath: buildStepPath(
        activeQuotes.length > 0 && postTradeQuotes.length > 0
          ? [activeQuotes[activeQuotes.length - 1]!, ...postTradeQuotes]
          : postTradeQuotes,
        'askPrice',
      ),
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
      <div className="chart-toolbar">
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
            <span className="swatch swatch-vwap" /> Interval VWAP
          </span>
          <span className="legend-item">
            <span className="swatch swatch-post" /> Post-Trade Movement (Excluded)
          </span>
          {excludedLateQuotes.length > 0 && (
            <span className="legend-item">
              <span className="swatch swatch-trap" /> Excluded Late Trap Quote
            </span>
          )}
        </div>
        <label className="chart-toggle">
          <input
            type="checkbox"
            checked={showHypotheticalWalk}
            onChange={(e) => setShowHypotheticalWalk(e.target.checked)}
          />
          <span>Hypothetical Mid Walk (non-fill)</span>
        </label>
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
              <line x1="0" y1="0" x2="0" y2="8" stroke="rgba(245, 158, 11, 0.14)" strokeWidth="2" />
            </pattern>
          </defs>

          {/* Phase background bands */}
          <rect
            x={PAD.left}
            y={PAD.top}
            width={Math.max(0, submitX - PAD.left)}
            height={layout.plotH}
            fill="rgba(148, 163, 184, 0.05)"
          />
          {lastFillX !== null ? (
            <>
              <rect
                x={submitX}
                y={PAD.top}
                width={Math.max(0, lastFillX - submitX)}
                height={layout.plotH}
                fill="rgba(56, 189, 248, 0.06)"
              />
              <rect
                x={lastFillX}
                y={PAD.top}
                width={Math.max(0, plotRight - lastFillX)}
                height={layout.plotH}
                fill="url(#postTradeHatch)"
              />
              <text
                x={Math.min(plotRight - 8, lastFillX + 8)}
                y={PAD.top + 14}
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

          {/* Gridlines & Y-axis labels */}
          {layout.yTicks.map((val, idx) => {
            const y = layout.yOf(val);
            return (
              <g key={`y-${idx}`}>
                <line
                  x1={PAD.left}
                  x2={plotRight}
                  y1={y}
                  y2={y}
                  stroke="rgba(148, 163, 184, 0.12)"
                  strokeDasharray="2 4"
                />
                <text x={PAD.left - 8} y={y + 4} textAnchor="end" className="chart-axis-text">
                  {val.toFixed(2)}
                </text>
              </g>
            );
          })}

          {/* X-axis relative ms labels */}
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
                  stroke="rgba(148, 163, 184, 0.08)"
                />
                <text x={x} y={plotBottom + 18} textAnchor="middle" className="chart-axis-text">
                  {label}
                </text>
              </g>
            );
          })}

          {/* Submit vertical marker */}
          <line
            x1={submitX}
            x2={submitX}
            y1={PAD.top}
            y2={plotBottom}
            stroke="#38bdf8"
            strokeWidth="1.5"
            strokeDasharray="4 3"
          />
          <text x={submitX + 4} y={PAD.top + 14} className="chart-phase-label chart-phase-submit">
            SUBMIT (t=0)
          </text>

          {/* Last fill vertical boundary */}
          {lastFillX !== null && (
            <line
              x1={lastFillX}
              x2={lastFillX}
              y1={PAD.top}
              y2={plotBottom}
              stroke="#f59e0b"
              strokeWidth="1.2"
              strokeDasharray="3 3"
            />
          )}

          {/* Prevailing Bid / Ask during pre-submit and execution */}
          {layout.activeBidPath && (
            <path
              d={layout.activeBidPath}
              fill="none"
              stroke="#22c55e"
              strokeWidth="1.6"
              opacity="0.85"
            />
          )}
          {layout.activeAskPath && (
            <path
              d={layout.activeAskPath}
              fill="none"
              stroke="#f43f5e"
              strokeWidth="1.6"
              opacity="0.85"
            />
          )}

          {/* Post-trade Bid / Ask (visibly dashed & muted) */}
          {layout.postBidPath && (
            <path
              d={layout.postBidPath}
              fill="none"
              stroke="#64748b"
              strokeWidth="1.3"
              strokeDasharray="5 4"
            />
          )}
          {layout.postAskPath && (
            <path
              d={layout.postAskPath}
              fill="none"
              stroke="#64748b"
              strokeWidth="1.3"
              strokeDasharray="5 4"
            />
          )}

          {/* Optional hypothetical midpoint book-walk (non-fill reference) */}
          {showHypotheticalWalk && layout.hypotheticalMidPath && (
            <path
              d={layout.hypotheticalMidPath}
              fill="none"
              stroke="#fbbf24"
              strokeWidth="1.4"
              strokeDasharray="2 3"
              opacity="0.8"
            />
          )}

          {/* Arrival Midpoint horizontal reference */}
          {arrivalMidpoint !== null && (
            <line
              x1={PAD.left}
              x2={plotRight}
              y1={layout.yOf(Number(arrivalMidpoint))}
              y2={layout.yOf(Number(arrivalMidpoint))}
              stroke="#38bdf8"
              strokeWidth="1.6"
              strokeDasharray="7 4"
            />
          )}

          {/* Interval VWAP horizontal reference */}
          {intervalVwap !== null && lastFillX !== null && (
            <line
              x1={submitX}
              x2={lastFillX}
              y1={layout.yOf(Number(intervalVwap))}
              y2={layout.yOf(Number(intervalVwap))}
              stroke="#a855f7"
              strokeWidth="2"
              strokeDasharray="2 3"
            />
          )}

          {/* Market Trade Prints */}
          {trades.map((tr) => {
            const cx = layout.xOf(tr.receiptTimeMs);
            const cy = layout.yOf(Number(tr.price));
            const isExec = tr.phase === 'EXECUTION';
            return (
              <circle
                key={tr.tradeId}
                cx={cx}
                cy={cy}
                r={isExec ? 4.5 : 3.5}
                fill="none"
                stroke={isExec ? '#a855f7' : '#64748b'}
                strokeWidth={isExec ? 2 : 1.3}
                onMouseEnter={() =>
                  setHoveredInfo(
                    `Market Print ${tr.tradeId}: ${tr.quantity} @ ${tr.price} (${tr.phase})`,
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
                    `EXCLUDED LATE QUOTE ${ex.quote.quoteId}: event=${ex.eventTimeDeltaMs}ms, receipt=+${ex.receiptTimeDeltaMs}ms, mid=${ex.midpoint}`,
                  )
                }
                onMouseLeave={() => setHoveredInfo(null)}
              >
                <polygon
                  points="0,-7 7,0 0,7 -7,0"
                  fill="rgba(239, 68, 68, 0.25)"
                  stroke="#ef4444"
                  strokeWidth="1.8"
                />
              </g>
            );
          })}

          {/* Actual Fills (clickable & linked to Fill Table) */}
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
                    `Actual Fill ${fill.venueFillId}: ${fill.side} ${fill.quantity} @ ${fill.price} (fee ${fill.feeAmount} ${fill.feeCurrency})`,
                  )
                }
                onMouseLeave={() => setHoveredInfo(null)}
              >
                {isSelected && (
                  <circle
                    cx={cx}
                    cy={cy}
                    r={12}
                    fill="rgba(56, 189, 248, 0.2)"
                    stroke="#38bdf8"
                    strokeWidth="2"
                  />
                )}
                <circle
                  cx={cx}
                  cy={cy}
                  r={6.5}
                  fill={fill.side === 'BUY' ? '#22d3ee' : '#fb7185'}
                  stroke="#020617"
                  strokeWidth="2"
                />
              </g>
            );
          })}

          {/* Axes border */}
          <rect
            x={PAD.left}
            y={PAD.top}
            width={layout.plotW}
            height={layout.plotH}
            fill="none"
            stroke="rgba(148, 163, 184, 0.22)"
          />
        </svg>
      </div>

      <div className="chart-footer-bar">
        <span className="chart-hover-status">
          {hoveredInfo ??
            'Click or hover an actual fill marker to cross-highlight its row in the fills table.'}
        </span>
      </div>
    </div>
  );
}
