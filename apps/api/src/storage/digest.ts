import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const FIXTURE_DATA_FILES = [
  'orders.jsonl',
  'fills.jsonl',
  'quotes.jsonl',
  'market_trades.jsonl',
] as const;

export const OPTIONAL_FIXTURE_FILES = ['l2_snapshots.jsonl'] as const;

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function computeDatasetDigest(datasetDir: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  for (const fileName of FIXTURE_DATA_FILES) {
    const filePath = path.join(datasetDir, fileName);
    const raw = await fs.readFile(filePath, 'utf8');
    // Normalize CRLF -> LF so digest is OS-independent across Windows and Linux CI
    const normalized = raw.replace(/\r\n/g, '\n');
    hash.update(`FILE:${fileName}\n`);
    hash.update(normalized);
    if (!normalized.endsWith('\n')) {
      hash.update('\n');
    }
  }
  for (const optFile of OPTIONAL_FIXTURE_FILES) {
    const filePath = path.join(datasetDir, optFile);
    if (await fileExists(filePath)) {
      const raw = await fs.readFile(filePath, 'utf8');
      const normalized = raw.replace(/\r\n/g, '\n');
      hash.update(`FILE:${optFile}\n`);
      hash.update(normalized);
      if (!normalized.endsWith('\n')) {
        hash.update('\n');
      }
    }
  }
  return hash.digest('hex');
}

export async function parseJsonlFile(filePath: string): Promise<unknown[]> {
  const raw = await fs.readFile(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const rows: unknown[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]?.trim() ?? '';
    if (line.length === 0) continue;
    try {
      rows.push(JSON.parse(line));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid JSON at ${path.basename(filePath)} line ${i + 1}: ${msg}`, {
        cause: err,
      });
    }
  }
  return rows;
}
