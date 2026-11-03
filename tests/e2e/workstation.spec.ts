import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { loadConfig } from '../../apps/api/src/config.js';
import { createServer, type ServerHandle } from '../../apps/api/src/server.js';

let serverHandle: ServerHandle | null = null;
let baseUrl = '';
let tempDataDir = '';

test.beforeAll(async () => {
  tempDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ew-e2e-'));
  const cfg = loadConfig({
    dataDir: tempDataDir,
    dbPath: path.join(tempDataDir, 'workstation.duckdb'),
    parquetDir: path.join(tempDataDir, 'parquet'),
    port: 0,
  });

  serverHandle = await createServer(cfg, {
    autoMigrate: true,
    autoIngestIfEmpty: true,
  });
  const address = await serverHandle.app.listen({ host: '127.0.0.1', port: 0 });
  baseUrl = address;
});

test.afterAll(async () => {
  if (serverHandle) {
    await serverHandle.close();
  }
  if (tempDataDir) {
    await fs.rm(tempDataDir, { recursive: true, force: true });
  }
});

test('keyboard-opens Golden Buy, verifies 100.60 / 65 bps / 101.50, cross-links fills, and switches benchmarks', async ({
  page,
}) => {
  await page.goto(baseUrl);
  await expect(page.getByTestId('order-item-ORD-GOLDEN-BUY')).toBeVisible();

  // Select another order first so opening Golden Buy with keyboard is a genuine transition
  await page.getByTestId('order-item-ORD-MIRRORED-SELL').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('drilldown-order-id')).toHaveText('ORD-MIRRORED-SELL');
  await expect(page.getByTestId('kpi-fill-avg')).toContainText('99.40');
  await expect(page.getByTestId('kpi-all-in-cost')).toContainText('+58.00 bps');

  // Use ArrowUp + Enter to open ORD-GOLDEN-BUY via keyboard
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');

  await expect(page.getByTestId('drilldown-order-id')).toHaveText('ORD-GOLDEN-BUY');
  await expect(page.getByTestId('kpi-fill-avg')).toContainText('100.60');
  await expect(page.getByTestId('kpi-all-in-cost')).toContainText('+65.00 bps');
  await expect(page.getByTestId('interval-vwap-value')).toContainText('101.50');

  // Switch benchmark to Interval Market VWAP and verify raw numbers update
  await page.getByTestId('benchmark-tab-vwap').click();
  await expect(page.getByTestId('kpi-benchmark-price')).toContainText('101.50');
  await expect(page.getByTestId('kpi-price-cost')).toContainText('-88.67 bps');
  await page.getByTestId('benchmark-tab-arrival').click();
  await expect(page.getByTestId('kpi-price-cost')).toContainText('+60.00 bps');

  // Verify TradingView Lightweight Charts canvas rendered non-zero dimensions
  const chartBox = await page
    .getByTestId('execution-chart-panel')
    .locator('canvas')
    .first()
    .boundingBox();
  expect(chartBox?.width ?? 0).toBeGreaterThan(200);
  expect(chartBox?.height ?? 0).toBeGreaterThan(100);

  // Click plotted fill marker and verify linked row highlights in the plain table
  await page.getByTestId('chart-fill-FILL-GB-2').click();
  await expect(page.getByTestId('fill-row-FILL-GB-2')).toHaveClass(/selected-row/);
});

test('inspects recorded Coinbase L2 book-walk and evaluates custom uploaded log', async ({
  page,
}) => {
  await page.goto(baseUrl);
  await page.getByTestId('dataset-select').selectOption('recorded-coinbase-sol-usd-v1');
  await expect(page.getByTestId('order-item-ORD-CB-SWEEP-25')).toBeVisible();
  await page.getByTestId('tab-l2-depth').click();
  await expect(page.getByTestId('l2-bookwalk-panel')).toContainText('L2 LEVEL(S) WALKED');

  // Open Custom Log Modal and evaluate sample JSON via POST /api/evaluate
  await page.getByTestId('open-upload-modal-btn').click();
  await page.getByTestId('evaluate-custom-log-btn').click();
  await expect(page.getByTestId('drilldown-order-id')).toHaveText('ORD-CUSTOM-01');
  await expect(page.getByTestId('kpi-all-in-cost')).toContainText('+65.00 bps');
});

test('exposes identical missing reasons in UI and real API for damaged samples', async ({
  page,
  request,
}) => {
  await page.goto(baseUrl);
  await page.getByTestId('dataset-select').selectOption('degraded-cases-v1');
  await expect(page.getByTestId('order-item-ORD-STALE-FAIL')).toBeVisible();

  // Check STALE_BENCHMARK_QUOTE parity
  await page.getByTestId('order-item-ORD-STALE-FAIL').click();
  await expect(page.getByTestId('reason-code-STALE_BENCHMARK_QUOTE')).toBeVisible();
  const staleApiRes = await request.get(
    `${baseUrl}/api/datasets/degraded-cases-v1/orders/ORD-STALE-FAIL`,
  );
  const staleApiJson = await staleApiRes.json();
  expect(staleApiJson.analysis.missingReasons[0].code).toBe('STALE_BENCHMARK_QUOTE');

  // Check UNSUPPORTED_FEE_CURRENCY parity: shows price cost, marks all-in unavailable
  await page.getByTestId('order-item-ORD-UNSUPPORTED-FX').click();
  await expect(page.getByTestId('reason-code-UNSUPPORTED_FEE_CURRENCY')).toBeVisible();
  await expect(page.getByTestId('kpi-price-cost')).toContainText('+60.00 bps');
  await expect(page.getByTestId('kpi-all-in-cost')).toHaveText('Unavailable');
  const fxApiRes = await request.get(
    `${baseUrl}/api/datasets/degraded-cases-v1/orders/ORD-UNSUPPORTED-FX`,
  );
  const fxApiJson = await fxApiRes.json();
  expect(fxApiJson.analysis.missingReasons.map((r: { code: string }) => r.code)).toContain(
    'UNSUPPORTED_FEE_CURRENCY',
  );
  expect(fxApiJson.analysis.arrivalBenchmark.priceCostBps).toBe('60.00');
  expect(fxApiJson.analysis.arrivalBenchmark.allInCostBps).toBeNull();
});

test('keeps plain fills data table accessible on narrow mobile viewport (375px) and replays busy burst', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(baseUrl);
  await expect(page.getByTestId('fills-table')).toBeVisible();

  const docOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
  );
  expect(docOverflow).toBe(true);
  await expect(page.getByTestId('fill-row-FILL-GB-1')).toBeVisible();

  // Switch to busy-burst-5k and run live browser frame-time replay
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.getByTestId('dataset-select').selectOption('busy-burst-5k');
  await expect(page.getByTestId('order-item-ORD-BURST-TWAP')).toBeVisible();
  await page.getByTestId('run-burst-replay-btn').click();
  await expect(page.getByTestId('burst-metrics')).toBeVisible({ timeout: 25_000 });
  await expect(page.getByTestId('burst-total-events')).toHaveText('5000');

  const p95Text = await page.getByTestId('burst-p95-ms').innerText();
  expect(Number.parseFloat(p95Text)).toBeGreaterThan(0);
});
