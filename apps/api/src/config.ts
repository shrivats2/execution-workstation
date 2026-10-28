import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Resolve repo root from apps/api/src or apps/api/dist
export const API_ROOT = path.resolve(__dirname, '..');
export const REPO_ROOT = path.resolve(API_ROOT, '..', '..');

export interface AppConfig {
  readonly dataDir: string;
  readonly dbPath: string;
  readonly parquetDir: string;
  readonly fixturesDir: string;
  readonly migrationsDir: string;
  readonly webDistDir: string;
  readonly host: string;
  readonly port: number;
  readonly requestTimeoutMs: number;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const dataDir = overrides.dataDir ?? process.env.EW_DATA_DIR ?? path.join(REPO_ROOT, 'data');
  const dbPath = overrides.dbPath ?? process.env.EW_DB_PATH ?? path.join(dataDir, 'workstation.duckdb');
  const parquetDir = overrides.parquetDir ?? path.join(dataDir, 'parquet');
  const fixturesDir =
    overrides.fixturesDir ?? process.env.EW_FIXTURES_DIR ?? path.join(REPO_ROOT, 'fixtures');
  const migrationsDir = overrides.migrationsDir ?? path.join(API_ROOT, 'migrations');
  const webDistDir =
    overrides.webDistDir ??
    process.env.EW_WEB_DIST_DIR ??
    path.join(REPO_ROOT, 'apps', 'web', 'dist');
  const host = overrides.host ?? process.env.EW_HOST ?? '127.0.0.1';
  const port = overrides.port ?? Number(process.env.EW_PORT ?? '4173');
  const requestTimeoutMs = overrides.requestTimeoutMs ?? 15_000;

  return {
    dataDir,
    dbPath,
    parquetDir,
    fixturesDir,
    migrationsDir,
    webDistDir,
    host,
    port,
    requestTimeoutMs,
  };
}
