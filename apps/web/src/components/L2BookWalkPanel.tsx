import type { L2BookWalkAnalysis, OrderSide } from '@ew/domain';
import { formatSignedBps } from '../formatters';

interface L2BookWalkPanelProps {
  readonly l2BookWalk: L2BookWalkAnalysis;
  readonly side: OrderSide;
  readonly baseAsset: string;
  readonly quoteCurrency: string;
}

export function L2BookWalkPanel({
  l2BookWalk,
  side,
  baseAsset,
  quoteCurrency,
}: L2BookWalkPanelProps) {
  if (l2BookWalk.status === 'UNAVAILABLE') {
    return (
      <div className="l2-empty-card" data-testid="l2-bookwalk-panel">
        <div className="panel-header">
          <h3>Level-2 Order-Book Walk (Counterfactual Sweep)</h3>
          <span className="role-pill">L1-ONLY SESSION</span>
        </div>
        <p className="muted-hint">
          {l2BookWalk.reason ?? 'No L2 snapshots available for this session.'} Switch to{' '}
          <strong>Recorded Coinbase L2 Capture · SOL-USD</strong> to inspect a live multi-level
          L2 book-walk against real Coinbase Exchange depth.
        </p>
      </div>
    );
  }

  return (
    <div className="l2-panel" data-testid="l2-bookwalk-panel">
      <div className="panel-header">
        <div>
          <h3>Level-2 Order-Book Walk vs. Actual Execution</h3>
          <p className="muted-hint">
            Counterfactual immediate {side === 'BUY' ? 'ask' : 'bid'} sweep on L2 snapshot{' '}
            <code className="mono">{l2BookWalk.snapshotId}</code> (age {l2BookWalk.snapshotAgeMs} ms).
            Non-fill reference only; assumes zero hidden liquidity or passive queue priority.
          </p>
        </div>
        <span className="status-pill status-filled">
          {l2BookWalk.levelsConsumed} L2 LEVEL(S) WALKED
        </span>
      </div>

      <div className="l2-kpis">
        <div className="l2-kpi">
          <span className="kpi-label">L2 Sweep VWAP</span>
          <strong className="mono">
            ${l2BookWalk.bookWalkVwapPrice} {quoteCurrency}
          </strong>
        </div>
        <div className="l2-kpi">
          <span className="kpi-label">L2 Sweep Impact vs Arrival</span>
          <strong className="mono">{formatSignedBps(l2BookWalk.bookWalkImpactVsArrivalBps)}</strong>
        </div>
        <div className="l2-kpi">
          <span className="kpi-label">Actual Fills vs L2 Sweep</span>
          <strong
            className={`mono ${
              l2BookWalk.actualVsBookWalkBps === null
                ? 'tone-muted'
                : Number(l2BookWalk.actualVsBookWalkBps) < 0
                  ? 'tone-better'
                  : 'tone-worse'
            }`}
          >
            {formatSignedBps(l2BookWalk.actualVsBookWalkBps)}
          </strong>
        </div>
        <div className="l2-kpi">
          <span className="kpi-label">Walked Qty</span>
          <strong className="mono">
            {l2BookWalk.walkedQuantity} / {l2BookWalk.targetQuantity} {baseAsset}
            {l2BookWalk.depthExhausted ? ' (Depth Exhausted)' : ''}
          </strong>
        </div>
      </div>

      <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>Book Level</th>
              <th>Price ({quoteCurrency})</th>
              <th>Resting Size ({baseAsset})</th>
              <th>Consumed ({baseAsset})</th>
              <th>Cumulative ({baseAsset})</th>
              <th>Level Notional ({quoteCurrency})</th>
            </tr>
          </thead>
          <tbody>
            {l2BookWalk.levels.map((lvl) => (
              <tr key={lvl.levelIndex}>
                <td className="mono">L{lvl.levelIndex}</td>
                <td className="mono">${lvl.price}</td>
                <td className="mono">{lvl.availableSize}</td>
                <td className="mono">{lvl.consumedSize}</td>
                <td className="mono">{lvl.cumulativeSize}</td>
                <td className="mono">${lvl.levelNotionalQuote}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
