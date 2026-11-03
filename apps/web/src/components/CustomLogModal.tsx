import { useState, type DragEvent } from 'react';
import { evaluateCustomBundle } from '../api';
import type { CustomEvaluateResponse } from '../types';

interface CustomLogModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onLoaded: (result: CustomEvaluateResponse) => void;
}

const SAMPLE_BUNDLE = {
  manifest: {
    schemaVersion: '1.0',
    datasetId: 'custom-uploaded-session',
    title: 'Custom Uploaded Execution Audit',
    description: 'User-uploaded JSON execution log evaluated via @ew/domain boundary API.',
    provenance: 'HAND_AUDITED_FIXTURE',
    source: 'Browser drag-and-drop upload',
    sourceLicense: 'User provided',
    session: 'custom-upload',
    venue: 'CUSTOM_SPOT',
    instrument: {
      symbol: 'SOL-USDC',
      baseAsset: 'SOL',
      quoteCurrency: 'USDC',
      units: 'BASE_UNITS',
      multiplier: '1',
      tickSize: '0.01',
      lotSize: '0.0001',
    },
    timestampPrecision: 'MILLISECOND',
    clockBasis: 'LOCAL_RECEIPT_UTC_MS',
    maxQuoteAgeMs: 5000,
    digest: { algorithm: 'SHA-256', value: 'user-uploaded' },
  },
  orders: [
    {
      orderId: 'ORD-CUSTOM-01',
      venue: 'CUSTOM_SPOT',
      instrument: 'SOL-USDC',
      side: 'BUY',
      submittedQuantity: '2',
      submissionTimeMs: 1764496800000,
      orderType: 'LIMIT',
      note: 'Custom uploaded partial execution sample (50% filled).',
    },
  ],
  fills: [
    {
      orderId: 'ORD-CUSTOM-01',
      venueFillId: 'CF-1',
      instrument: 'SOL-USDC',
      side: 'BUY',
      quantity: '0.4',
      price: '100.00',
      feeAmount: '0.02',
      feeCurrency: 'USDC',
      eventTimeMs: 1764496800018,
      receiptTimeMs: 1764496800020,
      ingestionSeq: 2,
      liquidityRole: 'TAKER',
    },
    {
      orderId: 'ORD-CUSTOM-01',
      venueFillId: 'CF-2',
      instrument: 'SOL-USDC',
      side: 'BUY',
      quantity: '0.6',
      price: '101.00',
      feeAmount: '0.03',
      feeCurrency: 'USDC',
      eventTimeMs: 1764496800040,
      receiptTimeMs: 1764496800045,
      ingestionSeq: 4,
      liquidityRole: 'TAKER',
    },
  ],
  quotes: [
    {
      quoteId: 'CQ-1',
      venue: 'CUSTOM_SPOT',
      instrument: 'SOL-USDC',
      bidPrice: '99.95',
      bidSize: '12',
      askPrice: '100.05',
      askSize: '12',
      eventTimeMs: 1764496799980,
      receiptTimeMs: 1764496799985,
      ingestionSeq: 1,
    },
    {
      quoteId: 'CQ-2',
      venue: 'CUSTOM_SPOT',
      instrument: 'SOL-USDC',
      bidPrice: '100.85',
      bidSize: '10',
      askPrice: '101.05',
      askSize: '10',
      eventTimeMs: 1764496800036,
      receiptTimeMs: 1764496800040,
      ingestionSeq: 3,
    },
  ],
  marketTrades: [
    {
      tradeId: 'CT-1',
      venue: 'CUSTOM_SPOT',
      instrument: 'SOL-USDC',
      price: '100.00',
      quantity: '1',
      aggressorSide: 'BUY',
      eventTimeMs: 1764496800010,
      receiptTimeMs: 1764496800012,
      ingestionSeq: 2,
    },
    {
      tradeId: 'CT-2',
      venue: 'CUSTOM_SPOT',
      instrument: 'SOL-USDC',
      price: '102.00',
      quantity: '3',
      aggressorSide: 'BUY',
      eventTimeMs: 1764496800032,
      receiptTimeMs: 1764496800035,
      ingestionSeq: 3,
    },
  ],
};

function parseCsvRows(csvText: string): Array<Record<string, string>> {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];
  const headers = lines[0]!.split(',').map((h) => h.trim());
  return lines.slice(1).map((line) => {
    const cols = line.split(',').map((c) => c.trim());
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      obj[h] = cols[idx] ?? '';
    });
    return obj;
  });
}

function parseUploadedTextToBundle(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    return JSON.parse(trimmed);
  }
  // Support CSV fill logs with recordType column (order, fill, quote, marketTrade)
  const rows = parseCsvRows(trimmed);
  if (rows.length === 0) {
    throw new Error('Expected a JSON bundle ({ manifest, orders, fills, quotes, marketTrades }) or typed CSV rows.');
  }
  const orders: unknown[] = [];
  const fills: unknown[] = [];
  const quotes: unknown[] = [];
  const marketTrades: unknown[] = [];
  for (const r of rows) {
    const kind = r.recordType ?? 'fill';
    const base = {
      ...r,
      ...(r.submissionTimeMs ? { submissionTimeMs: Number(r.submissionTimeMs) } : {}),
      ...(r.eventTimeMs ? { eventTimeMs: Number(r.eventTimeMs) } : {}),
      ...(r.receiptTimeMs ? { receiptTimeMs: Number(r.receiptTimeMs) } : {}),
      ...(r.ingestionSeq ? { ingestionSeq: Number(r.ingestionSeq) } : {}),
    };
    if (kind === 'order') orders.push(base);
    else if (kind === 'quote') quotes.push(base);
    else if (kind === 'marketTrade') marketTrades.push(base);
    else fills.push(base);
  }
  return {
    manifest: SAMPLE_BUNDLE.manifest,
    orders,
    fills,
    quotes,
    marketTrades,
  };
}

export function CustomLogModal({ open, onClose, onLoaded }: CustomLogModalProps) {
  const [rawText, setRawText] = useState(() => JSON.stringify(SAMPLE_BUNDLE, null, 2));
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  if (!open) return null;

  const handleFile = async (file: File) => {
    const text = await file.text();
    setRawText(text);
    setErr(null);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files[0];
    if (file) {
      void handleFile(file);
    }
  };

  const handleSubmit = async () => {
    setSubmitting(true);
    setErr(null);
    try {
      const parsed = parseUploadedTextToBundle(rawText);
      const res = await evaluateCustomBundle(parsed);
      if (res.orders.length === 0) {
        setErr(
          res.rejectedRecords.length > 0
            ? `All orders were rejected at boundary validation: ${res.rejectedRecords[0]?.reason}`
            : 'Uploaded bundle contains 0 valid orders.',
        );
        return;
      }
      onLoaded(res);
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Upload custom execution log">
      <div className="modal-card">
        <div className="modal-header">
          <div>
            <h3>Inspect Custom Execution Log</h3>
            <p className="muted-hint">
              Drop a JSON bundle or typed CSV file. Validated and scored strictly through the server{' '}
              <code>@ew/domain</code> engine via <code>POST /api/evaluate</code>.
            </p>
          </div>
          <button type="button" className="provenance-toggle" onClick={onClose}>
            Close
          </button>
        </div>

        <div
          className={`drop-zone ${dragOver ? 'drag-over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
        >
          <span>Drag & drop a <code>.json</code> or <code>.csv</code> log here, or </span>
          <label className="file-pick-link">
            browse file
            <input
              type="file"
              accept=".json,.csv,.txt"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleFile(f);
              }}
            />
          </label>
        </div>

        <textarea
          className="log-textarea mono"
          data-testid="custom-log-textarea"
          value={rawText}
          onChange={(e) => setRawText(e.target.value)}
          rows={12}
        />

        {err && <div className="error-inline">{err}</div>}

        <div className="modal-footer">
          <button
            type="button"
            className="provenance-toggle"
            onClick={() => {
              setRawText(JSON.stringify(SAMPLE_BUNDLE, null, 2));
              setErr(null);
            }}
          >
            Reset Sample JSON
          </button>
          <button
            type="button"
            className="btn-primary"
            data-testid="evaluate-custom-log-btn"
            disabled={submitting}
            onClick={() => void handleSubmit()}
          >
            {submitting ? 'Evaluating...' : 'Evaluate & Open in Workstation'}
          </button>
        </div>
      </div>
    </div>
  );
}
