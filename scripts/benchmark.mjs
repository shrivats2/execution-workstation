import { execSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { loadConfig } from '../apps/api/dist/config.js';
import { createServer } from '../apps/api/dist/server.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function getGitSha() {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  } catch {
    return 'uncommitted';
  }
}

async function main() {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ew-bench-'));
  const resultsDir = path.join(REPO_ROOT, 'benchmarks', 'results');
  await fs.mkdir(resultsDir, { recursive: true });

  const cfg = loadConfig({
    dataDir: workDir,
    dbPath: path.join(workDir, 'workstation.duckdb'),
    parquetDir: path.join(workDir, 'parquet'),
    fixturesDir: path.join(REPO_ROOT, 'fixtures'),
    webDistDir: path.join(REPO_ROOT, 'apps', 'web', 'dist'),
    port: 0,
  });

  const server = await createServer(cfg, { autoMigrate: true, autoIngestIfEmpty: true });
  const baseUrl = await server.app.listen({ host: '127.0.0.1', port: 0 });
  const browser = await chromium.launch({ headless: true });

  try {
    // 1. Measure API + DuckDB Parquet drilldown evaluation over busy-burst-5k (1 warmup + 10 runs)
    await fetch(`${baseUrl}/api/datasets/busy-burst-5k/orders/ORD-BURST-TWAP`);
    const apiSamplesMs = [];
    for (let i = 0; i < 10; i += 1) {
      const t0 = performance.now();
      const res = await fetch(`${baseUrl}/api/datasets/busy-burst-5k/orders/ORD-BURST-TWAP`);
      await res.json();
      apiSamplesMs.push(Number((performance.now() - t0).toFixed(2)));
    }
    const sortedApi = apiSamplesMs.slice().sort((a, b) => a - b);

    // 2. Measure real browser frame times replaying busy-burst-5k (1 warmup + 3 measured runs)
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    await page.goto(baseUrl);
    await page.getByTestId('dataset-select').selectOption('busy-burst-5k');
    await page.getByTestId('order-item-ORD-BURST-TWAP').waitFor({ state: 'visible' });

    const runBrowserBurst = async () => {
      await page.evaluate(() => {
        window.__EW_BURST_STATS__ = undefined;
      });
      await page.getByTestId('run-burst-replay-btn').click();
      await page.waitForFunction(() => Boolean(window.__EW_BURST_STATS__), null, {
        timeout: 30_000,
      });
      return page.evaluate(() => window.__EW_BURST_STATS__);
    };

    // Warm-up run
    await runBrowserBurst();

    const browserRuns = [];
    for (let r = 0; r < 3; r += 1) {
      browserRuns.push(await runBrowserBurst());
    }

    const allFrameDeltas = browserRuns.flatMap((r) => r.rawFrameDeltasMs);
    const sortedFrames = allFrameDeltas.slice().sort((a, b) => a - b);
    const p50UpdateRate = percentile(
      browserRuns.map((r) => r.updateRatePerSec).sort((a, b) => a - b),
      50,
    );

    const cpus = os.cpus();
    const report = {
      timestampUtc: new Date().toISOString(),
      gitCommit: getGitSha(),
      workload: {
        datasetId: 'busy-burst-5k',
        eventsPerReplay: 5000,
        quotes: 4000,
        marketTrades: 1000,
      },
      machine: {
        os: `${os.type()} ${os.release()} (${os.arch()})`,
        cpuModel: cpus[0]?.model ?? 'unknown',
        logicalCores: cpus.length,
        totalMemoryGb: Number((os.totalmem() / 1024 ** 3).toFixed(2)),
        nodeVersion: process.version,
        browserName: 'Chromium (Playwright headless)',
        browserVersion: browser.version(),
        viewport: '1280x860',
      },
      apiDrilldownBenchmark: {
        warmupRuns: 1,
        measuredRuns: apiSamplesMs.length,
        rawSamplesMs: apiSamplesMs,
        p50Ms: percentile(sortedApi, 50),
        p95Ms: percentile(sortedApi, 95),
        maxMs: sortedApi[sortedApi.length - 1],
      },
      browserReplayBenchmark: {
        warmupRuns: 1,
        measuredRuns: browserRuns.length,
        medianUpdateRatePerSec: p50UpdateRate,
        aggregateP50FrameMs: Number(percentile(sortedFrames, 50).toFixed(2)),
        aggregateP95FrameMs: Number(percentile(sortedFrames, 95).toFixed(2)),
        aggregateMaxFrameMs: Number((sortedFrames[sortedFrames.length - 1] ?? 0).toFixed(2)),
        runs: browserRuns,
      },
    };

    const outPath = path.join(resultsDir, 'latest.json');
    await fs.writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(
      JSON.stringify(
        {
          savedTo: outPath,
          machine: report.machine,
          apiDrilldownBenchmark: report.apiDrilldownBenchmark,
          browserReplaySummary: {
            warmupRuns: report.browserReplayBenchmark.warmupRuns,
            measuredRuns: report.browserReplayBenchmark.measuredRuns,
            medianUpdateRatePerSec: report.browserReplayBenchmark.medianUpdateRatePerSec,
            aggregateP50FrameMs: report.browserReplayBenchmark.aggregateP50FrameMs,
            aggregateP95FrameMs: report.browserReplayBenchmark.aggregateP95FrameMs,
            aggregateMaxFrameMs: report.browserReplayBenchmark.aggregateMaxFrameMs,
          },
        },
        null,
        2,
      ),
    );
    await context.close();
  } finally {
    await browser.close();
    await server.close();
    await fs.rm(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
