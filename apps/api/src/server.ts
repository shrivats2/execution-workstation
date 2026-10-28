import fs from 'node:fs/promises';
import path from 'node:path';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from './config.js';
import { DuckDbStore } from './storage/duckdb.js';
import { ingestAllFixtures } from './storage/ingest.js';
import { ExecutionRepository, RepositoryError } from './storage/repository.js';

const TelemetryQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(2000).default(250),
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
