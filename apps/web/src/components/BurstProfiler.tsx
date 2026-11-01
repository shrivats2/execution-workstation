import { useCallback, useEffect, useRef, useState } from 'react';
import { getTelemetryChunk } from '../api';

export interface BurstMeasurement {
  readonly datasetId: string;
  readonly totalEventsReplayed: number;
  readonly elapsedMs: number;
  readonly updateRatePerSec: number;
  readonly frameCount: number;
  readonly p50FrameMs: number;
  readonly p95FrameMs: number;
  readonly maxFrameMs: number;
  readonly userAgent: string;
  readonly rawFrameDeltasMs: readonly number[];
}

declare global {
  interface Window {
    __EW_BURST_STATS__?: BurstMeasurement;
  }
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)] ?? 0;
}

export function BurstProfiler({ datasetId }: { readonly datasetId: string }) {
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [stats, setStats] = useState<BurstMeasurement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cancelRef = useRef(false);

  useEffect(() => {
    return () => {
      cancelRef.current = true;
    };
  }, []);

  const runBurstReplay = useCallback(async () => {
    cancelRef.current = false;
    setRunning(true);
    setProgress(0);
    setError(null);

    try {
      // Load telemetry chunks (quotes + market prints) from DuckDB/Parquet API first
      const eventsAll: Array<{ receiptTimeMs: number; ingestionSeq: number; price: number }> = [];
      let offset = 0;
      const limit = 1000;
      while (true) {
        const chunk = await getTelemetryChunk(datasetId, offset, limit);
        for (const q of chunk.quotes) {
          eventsAll.push({
            receiptTimeMs: q.receiptTimeMs,
            ingestionSeq: q.ingestionSeq,
            price: (Number(q.bidPrice) + Number(q.askPrice)) / 2,
          });
        }
        for (const t of chunk.trades) {
          eventsAll.push({
            receiptTimeMs: t.receiptTimeMs,
            ingestionSeq: t.ingestionSeq,
            price: Number(t.price),
          });
        }
        if (!chunk.hasMore || cancelRef.current) break;
        offset += limit;
      }

      if (cancelRef.current) return;
      if (eventsAll.length === 0) {
        setError('No telemetry events available in this dataset.');
        setRunning(false);
        return;
      }

      eventsAll.sort((a, b) =>
        a.receiptTimeMs !== b.receiptTimeMs
          ? a.receiptTimeMs - b.receiptTimeMs
          : a.ingestionSeq - b.ingestionSeq,
      );

      // Replay in deterministic batches across rAF ticks to measure live frame times
      const batchSize = Math.max(25, Math.ceil(eventsAll.length / 90)); // ~90 frames
      const frameDeltas: number[] = [];
      let cursor = 0;
      const startTime = performance.now();
      let lastFrame = startTime;

      const drawBuffer: number[] = [];
      let minP = Infinity;
      let maxP = -Infinity;
      for (const ev of eventsAll) {
        if (ev.price < minP) minP = ev.price;
        if (ev.price > maxP) maxP = ev.price;
      }
      const span = Math.max(0.1, maxP - minP);

      await new Promise<void>((resolve) => {
        const step = (now: number) => {
          if (cancelRef.current) {
            resolve();
            return;
          }
          frameDeltas.push(Number((now - lastFrame).toFixed(3)));
          lastFrame = now;

          const end = Math.min(eventsAll.length, cursor + batchSize);
          for (let i = cursor; i < end; i += 1) {
            const pt = eventsAll[i];
            if (pt) drawBuffer.push(pt.price);
          }
          cursor = end;
          setProgress(Math.round((cursor / eventsAll.length) * 100));

          const canvas = canvasRef.current;
          if (canvas) {
            const ctx = canvas.getContext('2d');
            if (ctx) {
              const w = canvas.width;
              const h = canvas.height;
              ctx.clearRect(0, 0, w, h);
              ctx.fillStyle = '#090e1a';
              ctx.fillRect(0, 0, w, h);
              ctx.strokeStyle = '#38bdf8';
              ctx.lineWidth = 1.4;
              ctx.beginPath();
              const visible = drawBuffer.slice(-600);
              visible.forEach((p, idx) => {
                const x = visible.length > 1 ? (idx / (visible.length - 1)) * w : 0;
                const y = h - 8 - ((p - minP) / span) * (h - 16);
                if (idx === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
              });
              ctx.stroke();
            }
          }

          if (cursor < eventsAll.length) {
            requestAnimationFrame(step);
          } else {
            resolve();
          }
        };
        requestAnimationFrame((firstNow) => {
          lastFrame = firstNow;
          requestAnimationFrame(step);
        });
      });

      const elapsedMs = Math.max(1, performance.now() - startTime);
      const sorted = frameDeltas.slice().sort((a, b) => a - b);
      const result: BurstMeasurement = {
        datasetId,
        totalEventsReplayed: eventsAll.length,
        elapsedMs: Number(elapsedMs.toFixed(2)),
        updateRatePerSec: Math.round((eventsAll.length / elapsedMs) * 1000),
        frameCount: frameDeltas.length,
        p50FrameMs: Number(percentile(sorted, 50).toFixed(2)),
        p95FrameMs: Number(percentile(sorted, 95).toFixed(2)),
        maxFrameMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
        userAgent: navigator.userAgent,
        rawFrameDeltasMs: frameDeltas,
      };
      window.__EW_BURST_STATS__ = result;
      setStats(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  }, [datasetId]);

  return (
    <section className="burst-panel" data-testid="burst-profiler">
      <div className="burst-header">
        <div>
          <h3>Live Telemetry Burst Replay & Frame-Time Profiler</h3>
          <p className="muted-hint">
            Streams chunked Parquet quotes & market prints from the DuckDB API and measures
            real browser <code>requestAnimationFrame</code> deltas against a 60 Hz (16.7 ms) budget.
          </p>
        </div>
        <button
          type="button"
          className="btn-primary"
          data-testid="run-burst-replay-btn"
          disabled={running}
          onClick={() => void runBurstReplay()}
        >
          {running ? `Replaying (${progress}%)...` : 'Replay Burst Interval'}
        </button>
      </div>

      {error && <div className="error-inline">{error}</div>}

      <canvas ref={canvasRef} width={820} height={110} className="burst-canvas" />

      {stats && (
        <div className="burst-metrics" data-testid="burst-metrics">
          <div>
            <span className="metric-label">Replayed Updates</span>
            <strong className="mono" data-testid="burst-total-events">{stats.totalEventsReplayed}</strong>
          </div>
          <div>
            <span className="metric-label">Update Rate</span>
            <strong className="mono">{stats.updateRatePerSec.toLocaleString()} / sec</strong>
          </div>
          <div>
            <span className="metric-label">p50 Frame Time</span>
            <strong className="mono">{stats.p50FrameMs.toFixed(2)} ms</strong>
          </div>
          <div>
            <span className="metric-label">p95 Frame Time</span>
            <strong className="mono" data-testid="burst-p95-ms">
              {stats.p95FrameMs.toFixed(2)} ms
            </strong>
          </div>
          <div>
            <span className="metric-label">Max Frame Time</span>
            <strong className="mono">{stats.maxFrameMs.toFixed(2)} ms</strong>
          </div>
          <div>
            <span className="metric-label">Frames Captured</span>
            <strong className="mono">{stats.frameCount}</strong>
          </div>
        </div>
      )}
    </section>
  );
}
