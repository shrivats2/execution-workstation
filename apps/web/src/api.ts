import type {
  ApiErrorPayload,
  CustomEvaluateResponse,
  DatasetSummary,
  OrderDrilldownResponse,
  OrderSummaryItem,
  TelemetryChunkResponse,
} from './types';

export class ApiClientError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'ApiClientError';
    this.code = code;
    this.status = status;
  }
}

async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, signal ? { signal } : undefined);
  if (!res.ok) {
    let payload: ApiErrorPayload = {};
    try {
      payload = (await res.json()) as ApiErrorPayload;
    } catch {
      // ignore non-json
    }
    throw new ApiClientError(
      payload.error?.code ?? 'HTTP_ERROR',
      payload.error?.message ?? `Request failed (${res.status})`,
      res.status,
    );
  }
  return (await res.json()) as T;
}

export async function listDatasets(signal?: AbortSignal): Promise<DatasetSummary[]> {
  const data = await fetchJson<{ datasets: DatasetSummary[] }>('/api/datasets', signal);
  return data.datasets;
}

export async function listOrders(
  datasetId: string,
  signal?: AbortSignal,
): Promise<{ orders: OrderSummaryItem[] }> {
  return fetchJson<{ orders: OrderSummaryItem[] }>(
    `/api/datasets/${encodeURIComponent(datasetId)}/orders`,
    signal,
  );
}

export async function getOrderDrilldown(
  datasetId: string,
  orderId: string,
  signal?: AbortSignal,
): Promise<OrderDrilldownResponse> {
  return fetchJson<OrderDrilldownResponse>(
    `/api/datasets/${encodeURIComponent(datasetId)}/orders/${encodeURIComponent(orderId)}`,
    signal,
  );
}

export async function getTelemetryChunk(
  datasetId: string,
  offset: number,
  limit: number,
  signal?: AbortSignal,
): Promise<TelemetryChunkResponse> {
  return fetchJson<TelemetryChunkResponse>(
    `/api/datasets/${encodeURIComponent(datasetId)}/telemetry?offset=${offset}&limit=${limit}`,
    signal,
  );
}

export async function evaluateCustomBundle(
  bundle: unknown,
  signal?: AbortSignal,
): Promise<CustomEvaluateResponse> {
  const res = await fetch('/api/evaluate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(bundle),
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) {
    let payload: ApiErrorPayload = {};
    try {
      payload = (await res.json()) as ApiErrorPayload;
    } catch {
      // ignore non-json
    }
    throw new ApiClientError(
      payload.error?.code ?? 'HTTP_ERROR',
      payload.error?.message ?? `Evaluation failed (${res.status})`,
      res.status,
    );
  }
  return (await res.json()) as CustomEvaluateResponse;
}
