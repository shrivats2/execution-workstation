import fs from 'node:fs/promises';
import path from 'node:path';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import {
  DatasetValidationError,
  evaluateOrderExecution,
  validateDatasetAtBoundary,
} from '@ew/domain';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from './config.js';
import { DuckDbStore } from './storage/duckdb.js';
import { ingestAllFixtures } from './storage/ingest.js';
import {
  buildTimelineForOrder,
  ExecutionRepository,
  RepositoryError,
  type OrderDrilldownResponse,
  type OrderSummaryItem,
} from './storage/repository.js';

const TelemetryQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(2000).default(250),
});

const CustomBundleSchema = z.object({
  manifest: z.unknown(),
  orders: z.array(z.unknown()).max(5000),
  fills: z.array(z.unknown()).max(50_000),
  quotes: z.array(z.unknown()).max(50_000),
  marketTrades: z.array(z.unknown()).max(50_000),
  l2Snapshots: z.array(z.unknown()).max(5000).optional(),
});

export interface ServerHandle {
  readonly app: FastifyInstance;
  readonly store: DuckDbStore;
  readonly repo: ExecutionRepository;
  close(): Promise<void>;
}

export async function createServer(
  config: AppConfig,
  options: { autoMigrate?: boolean; autoIngestIfEmpty?: boolean } = {},
): Promise<ServerHandle> {
  const store = await DuckDbStore.open(config.dbPath);
  if (options.autoMigrate !== false) {
    await store.runMigrations(config.migrationsDir);
  }

  const repo = new ExecutionRepository(store);
  if (options.autoIngestIfEmpty) {
    const health = await repo.getHealth();
    if (health.datasetCount === 0) {
      await ingestAllFixtures({
        store,
        fixturesDir: config.fixturesDir,
        parquetRoot: config.parquetDir,
      });
    }
  }

  const app = Fastify({
    logger: false,
    requestTimeout: config.requestTimeoutMs,
    bodyLimit: 10 * 1024 * 1024,
  });

  await app.register(cors, { origin: true });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof RepositoryError) {
      return reply.status(err.statusCode).send({
        error: {
          code: err.code,
          message: err.message,
        },
      });
    }
    if (err instanceof DatasetValidationError) {
      return reply.status(400).send({
        error: {
          code: err.code,
          message: err.message,
        },
      });
    }
    if (err instanceof z.ZodError) {
      return reply.status(400).send({
        error: {
          code: 'INVALID_QUERY',
          message: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        },
      });
    }
    const message = err instanceof Error ? err.message : 'Internal server error';
    return reply.status(500).send({
      error: {
        code: 'INTERNAL_ERROR',
        message,
      },
    });
  });

  app.get('/api/health', async () => {
    return repo.getHealth();
  });

  app.get('/api/datasets', async () => {
    const datasets = await repo.listDatasets();
    return { datasets };
  });

  app.get('/api/datasets/:datasetId/orders', async (request) => {
    const { datasetId } = request.params as { datasetId: string };
    return repo.listOrders(datasetId);
  });

  app.get('/api/datasets/:datasetId/orders/:orderId', async (request) => {
    const { datasetId, orderId } = request.params as { datasetId: string; orderId: string };
    return repo.getOrderDrilldown(datasetId, orderId);
  });

  app.get('/api/datasets/:datasetId/telemetry', async (request) => {
    const { datasetId } = request.params as { datasetId: string };
    const query = TelemetryQuerySchema.parse(request.query);
    return repo.getTelemetryChunk(datasetId, query.offset, query.limit);
  });

  // Stateless custom log evaluation via boundary validation + authoritative @ew/domain
  app.post('/api/evaluate', async (request) => {
    const body = CustomBundleSchema.parse(request.body);
    const validated = validateDatasetAtBoundary({
      manifest: body.manifest,
      orders: body.orders,
      fills: body.fills,
      quotes: body.quotes,
      marketTrades: body.marketTrades,
      ...(body.l2Snapshots ? { l2Snapshots: body.l2Snapshots } : {}),
    });

    const summaries: OrderSummaryItem[] = [];
    const drilldowns: Record<string, OrderDrilldownResponse> = {};

    for (const order of validated.orders) {
      const analysis = evaluateOrderExecution({
        manifest: validated.manifest,
        order,
        fills: validated.fills,
        quotes: validated.quotes,
        marketTrades: validated.marketTrades,
        l2Snapshots: validated.l2Snapshots,
      });

      summaries.push({
        orderId: order.orderId,
        venue: order.venue,
        instrument: order.instrument,
        side: order.side,
        orderType: order.orderType,
        submittedQuantity: analysis.submittedQuantity,
        filledQuantity: analysis.filledQuantity,
        residualQuantity: analysis.residualQuantity,
        fillPercentage: analysis.fillPercentage,
        executionStatus: analysis.executionStatus,
        submissionTimeMs: order.submissionTimeMs,
        fillAveragePrice: analysis.fillAveragePrice,
        arrivalMidpoint: analysis.arrivalBenchmark.benchmarkPrice,
        arrivalQuoteAgeMs: analysis.arrivalQuote?.quoteAgeMs ?? null,
        arrivalPriceCostBps: analysis.arrivalBenchmark.priceCostBps,
        arrivalFeeCostBps: analysis.arrivalBenchmark.feeCostBps,
        arrivalAllInCostBps: analysis.arrivalBenchmark.allInCostBps,
        intervalVwapPrice: analysis.intervalVwapBenchmark.benchmarkPrice,
        intervalVwapAllInCostBps: analysis.intervalVwapBenchmark.allInCostBps,
        missingReasonCodes: analysis.missingReasons.map((r) => r.code),
        ...(order.note ? { note: order.note } : {}),
      });

      drilldowns[order.orderId] = {
        manifest: validated.manifest,
        analysis,
        timeline: buildTimelineForOrder({
          order,
          analysis,
          quotes: validated.quotes,
          marketTrades: validated.marketTrades,
          totalQuotesInDataset: validated.quotes.length,
          totalTradesInDataset: validated.marketTrades.length,
        }),
        rejectedAtIngest: validated.rejectedRecords,
      };
    }

    return {
      manifest: validated.manifest,
      orders: summaries,
      drilldowns,
      rejectedRecords: validated.rejectedRecords,
      counts: {
        orders: validated.orders.length,
        fills: validated.fills.length,
        quotes: validated.quotes.length,
        marketTrades: validated.marketTrades.length,
        l2Snapshots: validated.l2Snapshots.length,
      },
    };
  });

  // Serve built frontend bundle when present so `pnpm start` delivers a single-origin demo
  try {
    const stat = await fs.stat(path.join(config.webDistDir, 'index.html'));
    if (stat.isFile()) {
      await app.register(fastifyStatic, {
        root: config.webDistDir,
        prefix: '/',
      });
      app.setNotFoundHandler(async (request, reply) => {
        if (request.url.startsWith('/api/')) {
          return reply.status(404).send({
            error: {
              code: 'ROUTE_NOT_FOUND',
              message: `Unknown API route: ${request.method} ${request.url}`,
            },
          });
        }
        return reply.sendFile('index.html');
      });
    }
  } catch {
    // Web dist optional in API-only dev/test mode
  }

  return {
    app,
    store,
    repo,
    async close() {
      app.server.closeAllConnections?.();
      await app.close();
      store.close();
    },
  };
}
