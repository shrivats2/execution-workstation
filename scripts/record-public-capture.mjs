import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(REPO_ROOT, 'fixtures', 'recorded-coinbase-sol-usd-v1');

const PRODUCT = 'SOL-USD';
const VENUE = 'COINBASE_EXCHANGE';
const SAMPLE_COUNT = 16;
const INTERVAL_MS = 750;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toJsonl(rows) {
  if (rows.length === 0) return '';
  return `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;
}

function computeDigestFromStrings(filesMap) {
  const hash = crypto.createHash('sha256');
  for (const fileName of [
    'orders.jsonl',
    'fills.jsonl',
    'quotes.jsonl',
    'market_trades.jsonl',
    'l2_snapshots.jsonl',
  ]) {
    const normalized = filesMap[fileName].replace(/\r\n/g, '\n');
    hash.update(`FILE:${fileName}\n`);
    hash.update(normalized);
    if (!normalized.endsWith('\n')) {
      hash.update('\n');
    }
  }
  return hash.digest('hex');
}

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'execution-quality-workstation/0.1 (portfolio-capture)' },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return res.json();
}

async function main() {
  console.log(`Capturing ${SAMPLE_COUNT} real L2 snapshots + public prints from Coinbase Exchange (${PRODUCT})...`);
  const quotes = [];
  const l2Snapshots = [];
  const tradesById = new Map();
  let seq = 1;

  for (let i = 0; i < SAMPLE_COUNT; i += 1) {
    const book = await fetchJson(`https://api.exchange.coinbase.com/products/${PRODUCT}/book?level=2`);
    const receiptTimeMs = Date.now();
    const bids = (book.bids ?? []).slice(0, 15).map(([price, size]) => ({
      price: String(price),
      size: String(size),
    }));
    const asks = (book.asks ?? []).slice(0, 15).map(([price, size]) => ({
      price: String(price),
      size: String(size),
    }));

    if (bids.length > 0 && asks.length > 0) {
      const snapSeq = seq++;
      l2Snapshots.push({
        snapshotId: `CB-L2-${String(i + 1).padStart(3, '0')}`,
        venue: VENUE,
        instrument: PRODUCT,
        eventTimeMs: receiptTimeMs,
        receiptTimeMs,
        ingestionSeq: snapSeq,
        bids,
        asks,
      });
      quotes.push({
        quoteId: `CB-Q-${String(i + 1).padStart(3, '0')}`,
        venue: VENUE,
        instrument: PRODUCT,
        bidPrice: bids[0].price,
        bidSize: bids[0].size,
        askPrice: asks[0].price,
        askSize: asks[0].size,
        eventTimeMs: receiptTimeMs,
        receiptTimeMs,
        ingestionSeq: seq++,
      });
    }

    const rawTrades = await fetchJson(
      `https://api.exchange.coinbase.com/products/${PRODUCT}/trades?limit=40`,
    );
    const tradeReceiptMs = Date.now();
    for (const t of rawTrades) {
      const tradeId = `CB-TRD-${t.trade_id}`;
      if (!tradesById.has(tradeId)) {
        const eventMs = Date.parse(t.time);
        const safeEventMs = Number.isFinite(eventMs) ? eventMs : tradeReceiptMs;
        tradesById.set(tradeId, {
          tradeId,
          venue: VENUE,
          instrument: PRODUCT,
          price: Number(t.price).toFixed(2),
          quantity: String(t.size),
          aggressorSide: t.side === 'buy' ? 'BUY' : t.side === 'sell' ? 'SELL' : 'UNKNOWN',
          eventTimeMs: safeEventMs,
          // Preserve real exchange trade timestamp (clamped to never exceed poll receipt time)
          receiptTimeMs: Math.min(tradeReceiptMs, Math.max(safeEventMs, safeEventMs)),
          ingestionSeq: seq++,
        });
      }
    }

    if (i < SAMPLE_COUNT - 1) {
      await sleep(INTERVAL_MS);
    }
  }

  const marketTrades = Array.from(tradesById.values()).sort((a, b) =>
    a.receiptTimeMs !== b.receiptTimeMs
      ? a.receiptTimeMs - b.receiptTimeMs
      : a.ingestionSeq - b.ingestionSeq,
  );

  if (l2Snapshots.length < 3 || quotes.length < 3) {
    throw new Error('Insufficient L2 snapshots captured');
  }

  // Construct two explicitly labeled synthetic parent orders timed inside the real recorded window
  const snapStart = l2Snapshots[1];
  const snapMid = l2Snapshots[Math.floor(l2Snapshots.length / 2)];
  const snapEnd = l2Snapshots[l2Snapshots.length - 1];

  const tBuySubmit = snapStart.receiptTimeMs + 50;
  const bestAsk1 = Number(snapStart.asks[0].price);
  const ask2 = Number((snapStart.asks[1] ?? snapStart.asks[0]).price);
  const buyDuration = Math.max(1200, Math.floor((snapMid.receiptTimeMs - tBuySubmit) * 0.8));

  const tSellSubmit = snapMid.receiptTimeMs + 50;
  const bestBid1 = Number(snapMid.bids[0].price);
  const bid2 = Number((snapMid.bids[1] ?? snapMid.bids[0]).price);
  const sellDuration = Math.max(1200, Math.floor((snapEnd.receiptTimeMs - tSellSubmit) * 0.8));

  const orders = [
    {
      orderId: 'ORD-CB-SWEEP-25',
      venue: VENUE,
      instrument: PRODUCT,
      side: 'BUY',
      submittedQuantity: '25',
      submissionTimeMs: tBuySubmit,
      orderType: 'IOC',
      note: 'Synthetic 25 SOL buy evaluated against real recorded Coinbase Exchange L2 book & public trades.',
    },
    {
      orderId: 'ORD-CB-PASSIVE-40',
      venue: VENUE,
      instrument: PRODUCT,
      side: 'SELL',
      submittedQuantity: '40',
      submissionTimeMs: tSellSubmit,
      orderType: 'LIMIT',
      note: 'Synthetic 40 SOL sell evaluated against real recorded Coinbase Exchange L2 depth & prints.',
    },
  ];

  const fills = [
    {
      orderId: 'ORD-CB-SWEEP-25',
      venueFillId: 'CB-SYN-FILL-1',
      instrument: PRODUCT,
      side: 'BUY',
      quantity: '10',
      price: bestAsk1.toFixed(2),
      feeAmount: (10 * bestAsk1 * 0.0005).toFixed(4),
      feeCurrency: 'USD',
      eventTimeMs: tBuySubmit + 200,
      receiptTimeMs: tBuySubmit + 220,
      ingestionSeq: 9001,
      liquidityRole: 'TAKER',
    },
    {
      orderId: 'ORD-CB-SWEEP-25',
      venueFillId: 'CB-SYN-FILL-2',
      instrument: PRODUCT,
      side: 'BUY',
      quantity: '15',
      price: ask2.toFixed(2),
      feeAmount: (15 * ask2 * 0.0005).toFixed(4),
      feeCurrency: 'USD',
      eventTimeMs: tBuySubmit + buyDuration - 20,
      receiptTimeMs: tBuySubmit + buyDuration,
      ingestionSeq: 9002,
      liquidityRole: 'TAKER',
    },
    {
      orderId: 'ORD-CB-PASSIVE-40',
      venueFillId: 'CB-SYN-FILL-3',
      instrument: PRODUCT,
      side: 'SELL',
      quantity: '25',
      price: bestBid1.toFixed(2),
      feeAmount: (-25 * bestBid1 * 0.0001).toFixed(4),
      feeCurrency: 'USD',
      eventTimeMs: tSellSubmit + 200,
      receiptTimeMs: tSellSubmit + 220,
      ingestionSeq: 9003,
      liquidityRole: 'MAKER',
    },
    {
      orderId: 'ORD-CB-PASSIVE-40',
      venueFillId: 'CB-SYN-FILL-4',
      instrument: PRODUCT,
      side: 'SELL',
      quantity: '15',
      price: bid2.toFixed(2),
      feeAmount: (15 * bid2 * 0.0004).toFixed(4),
      feeCurrency: 'USD',
      eventTimeMs: tSellSubmit + sellDuration - 20,
      receiptTimeMs: tSellSubmit + sellDuration,
      ingestionSeq: 9004,
      liquidityRole: 'TAKER',
    },
  ];

  const files = {
    'orders.jsonl': toJsonl(orders),
    'fills.jsonl': toJsonl(fills),
    'quotes.jsonl': toJsonl(quotes),
    'market_trades.jsonl': toJsonl(marketTrades),
    'l2_snapshots.jsonl': toJsonl(l2Snapshots),
  };

  const digestValue = computeDigestFromStrings(files);
  const manifest = {
    schemaVersion: '1.0',
    datasetId: 'recorded-coinbase-sol-usd-v1',
    title: 'Coinbase Exchange Public L2 Capture (SOL-USD)',
    description:
      'Recorded public Coinbase Exchange SOL-USD Level-2 order-book snapshots (top 15 levels) and public market trades, paired with explicitly labeled synthetic test orders to evaluate real L2 book-walk slippage.',
    provenance: 'RECORDED_CAPTURE',
    source: `Public unauthenticated market data from api.exchange.coinbase.com/products/${PRODUCT} captured ${new Date(snapStart.receiptTimeMs).toISOString()}; orders/fills are synthetic counterfactuals.`,
    sourceLicense: 'Public market feed facts + MIT synthetic order overlay',
    session: `${new Date(snapStart.receiptTimeMs).toISOString()}/coinbase-sol-usd-l2`,
    venue: VENUE,
    instrument: {
      symbol: PRODUCT,
      baseAsset: 'SOL',
      quoteCurrency: 'USD',
      units: 'BASE_UNITS',
      multiplier: '1',
      tickSize: '0.01',
      lotSize: '0.0001',
    },
    timestampPrecision: 'MILLISECOND',
    clockBasis: 'LOCAL_RECEIPT_UTC_MS',
    maxQuoteAgeMs: 10000,
    digest: {
      algorithm: 'SHA-256',
      value: digestValue,
    },
  };

  await fs.mkdir(OUT_DIR, { recursive: true });
  await fs.writeFile(path.join(OUT_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  for (const [name, content] of Object.entries(files)) {
    await fs.writeFile(path.join(OUT_DIR, name), content, 'utf8');
  }

  console.log(
    JSON.stringify(
      {
        capturedDataset: 'recorded-coinbase-sol-usd-v1',
        digestValue,
        counts: {
          orders: orders.length,
          fills: fills.length,
          quotes: quotes.length,
          marketTrades: marketTrades.length,
          l2Snapshots: l2Snapshots.length,
        },
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
