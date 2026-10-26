import { describe, expect, it } from 'vitest';
import {
  DatasetValidationError,
  validateDatasetAtBoundary,
  validateManifest,
} from '../src/index.js';

const VALID_MANIFEST = {
  schemaVersion: '1.0',
  datasetId: 'valid-v1',
  title: 'Valid Test',
  description: 'Test',
  provenance: 'HAND_AUDITED_FIXTURE',
  source: 'Self-authored',
  sourceLicense: 'MIT',
  session: 'session-1',
  venue: 'SIM_APEX_SPOT',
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
  digest: { algorithm: 'SHA-256', value: 'abc123' },
};

describe('Boundary schema validation', () => {
  it('rejects unsupported schemaVersion with an actionable error', () => {
    expect(() => validateManifest({ ...VALID_MANIFEST, schemaVersion: '2.0' })).toThrowError(
      DatasetValidationError,
    );
    try {
      validateManifest({ ...VALID_MANIFEST, schemaVersion: '2.0' });
    } catch (err) {
      expect(err).toBeInstanceOf(DatasetValidationError);
      expect((err as DatasetValidationError).code).toBe('UNSUPPORTED_SCHEMA_VERSION');
      expect((err as Error).message).toContain('Supported versions: ["1.0"]');
    }
  });

  it('rejects crossed quotes, negative quantities, and invalid decimals cleanly in rejectedRecords', () => {
    const validated = validateDatasetAtBoundary({
      manifest: VALID_MANIFEST,
      orders: [
        {
          orderId: 'bad-ord',
          venue: 'SIM_APEX_SPOT',
          instrument: 'SOL-USDC',
          side: 'BUY',
          submittedQuantity: '-1',
          submissionTimeMs: 1000,
          orderType: 'LIMIT',
        },
      ],
      fills: [
        {
          orderId: 'bad-ord',
          venueFillId: 'bad-fill',
          instrument: 'SOL-USDC',
          side: 'BUY',
          quantity: '0',
          price: '100',
          feeAmount: '0.05',
          feeCurrency: 'USDC',
          eventTimeMs: 1001,
          receiptTimeMs: 1002,
          ingestionSeq: 1,
        },
      ],
      quotes: [
        {
          quoteId: 'crossed-q',
          venue: 'SIM_APEX_SPOT',
          instrument: 'SOL-USDC',
          bidPrice: '101.00',
          bidSize: '1',
          askPrice: '100.00',
          askSize: '1',
          eventTimeMs: 999,
          receiptTimeMs: 999,
          ingestionSeq: 1,
        },
      ],
      marketTrades: [
        {
          tradeId: 'nan-trade',
          venue: 'SIM_APEX_SPOT',
          instrument: 'SOL-USDC',
          price: 'NaN',
          quantity: '1',
          aggressorSide: 'BUY',
          eventTimeMs: 1001,
          receiptTimeMs: 1002,
          ingestionSeq: 1,
        },
      ],
    });

    expect(validated.orders).toHaveLength(0);
    expect(validated.fills).toHaveLength(0);
    expect(validated.quotes).toHaveLength(0);
    expect(validated.marketTrades).toHaveLength(0);
    expect(validated.rejectedRecords).toHaveLength(4);
    expect(validated.rejectedRecords.map((r) => r.code)).toEqual([
      'NON_POSITIVE_VALUE',
      'NON_POSITIVE_VALUE',
      'CROSSED_QUOTE',
      'INVALID_DECIMAL',
    ]);
  });
});
