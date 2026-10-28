import fs from 'node:fs/promises';
import { loadConfig } from './config.js';
import { createServer } from './server.js';
import { DuckDbStore } from './storage/duckdb.js';
import { ingestAllFixtures, IngestionError } from './storage/ingest.js';

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  return undefined;
}

async function main(): Promise<void> {
  const [, , command = 'serve', ...rest] = process.argv;
  const config = loadConfig();

  if (command === 'migrate') {
    const fresh = rest.includes('--fresh');
    if (fresh) {
      await fs.rm(config.dbPath, { force: true });
      await fs.rm(`${config.dbPath}.wal`, { force: true });
      await fs.rm(config.parquetDir, { recursive: true, force: true });
    }
    const store = await DuckDbStore.open(config.dbPath);
    try {
      const applied = await store.runMigrations(config.migrationsDir);
      console.log(
        JSON.stringify({
          command: 'migrate',
          dbPath: config.dbPath,
          newlyApplied: applied,
        }),
      );
    } finally {
      store.close();
    }
    return;
  }

  if (command === 'ingest') {
    const fresh = rest.includes('--fresh');
    const datasetFilter = getFlagValue(rest, '--dataset');
    if (fresh) {
      await fs.rm(config.dbPath, { force: true });
      await fs.rm(`${config.dbPath}.wal`, { force: true });
      await fs.rm(config.parquetDir, { recursive: true, force: true });
    }
    const store = await DuckDbStore.open(config.dbPath);
    try {
      await store.runMigrations(config.migrationsDir);
      const results = await ingestAllFixtures({
        store,
        fixturesDir: config.fixturesDir,
        parquetRoot: config.parquetDir,
        ...(datasetFilter ? { datasetFilter } : {}),
      });
      console.log(JSON.stringify({ command: 'ingest', results }, null, 2));
    } finally {
      store.close();
    }
    return;
  }

  if (command === 'serve') {
    const portFlag = getFlagValue(rest, '--port');
    const finalConfig = {
      ...config,
      ...(portFlag ? { port: Number(portFlag) } : {}),
    };
    const handle = await createServer(finalConfig, {
      autoMigrate: true,
      autoIngestIfEmpty: true,
    });
    await handle.app.listen({
      host: finalConfig.host,
      port: finalConfig.port,
    });
    console.log(
      `Execution Workstation API listening at http://${finalConfig.host}:${finalConfig.port} (db: ${finalConfig.dbPath})`,
    );

    const shutdown = async () => {
      await handle.close();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return;
  }

  console.error(`Unknown command "${command}". Expected: migrate | ingest | serve`);
  process.exit(1);
}

main().catch((err) => {
  if (err instanceof IngestionError) {
    console.error(`[${err.code}] ${err.message}`);
  } else {
    console.error(err);
  }
  process.exit(1);
});
