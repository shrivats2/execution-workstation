import fs from 'node:fs/promises';
import path from 'node:path';
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';

export class DuckDbStore {
  private readonly instance: DuckDBInstance;
  readonly dbPath: string;

  private constructor(instance: DuckDBInstance, dbPath: string) {
    this.instance = instance;
    this.dbPath = dbPath;
  }

  static async open(dbPath: string): Promise<DuckDbStore> {
    if (dbPath !== ':memory:') {
      await fs.mkdir(path.dirname(dbPath), { recursive: true });
    }
    const instance = await DuckDBInstance.create(dbPath);
    return new DuckDbStore(instance, dbPath);
  }

  async connect(): Promise<DuckDBConnection> {
    return this.instance.connect();
  }

  async withConnection<T>(fn: (conn: DuckDBConnection) => Promise<T>): Promise<T> {
    const conn = await this.connect();
    try {
      return await fn(conn);
    } finally {
      conn.closeSync();
    }
  }

  async runMigrations(migrationsDir: string): Promise<readonly string[]> {
    const entries = await fs.readdir(migrationsDir, { withFileTypes: true });
    const sqlFiles = entries
      .filter((e) => e.isFile() && e.name.endsWith('.sql'))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));

    return this.withConnection(async (conn) => {
      await conn.run(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version VARCHAR PRIMARY KEY,
          applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
      `);

      const existingReader = await conn.runAndReadAll(
        'SELECT version FROM schema_migrations ORDER BY version ASC',
      );
      const applied = new Set(
        existingReader.getRowObjects().map((r) => String(r.version)),
      );

      const newlyApplied: string[] = [];
      for (const file of sqlFiles) {
        if (applied.has(file)) continue;
        const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
        await conn.run('BEGIN TRANSACTION');
        try {
          await conn.run(sql);
          await conn.run('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
          await conn.run('COMMIT');
          newlyApplied.push(file);
        } catch (err) {
          await conn.run('ROLLBACK');
          throw err;
        }
      }
      return newlyApplied;
    });
  }

  close(): void {
    this.instance.closeSync();
  }
}

export function sqlPathLiteral(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').replace(/'/g, "''");
  return `'${normalized}'`;
}
