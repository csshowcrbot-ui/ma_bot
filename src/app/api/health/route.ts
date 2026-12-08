import { createTraceId, okResponse } from '@/lib/http/response';
import { getStorageMode, type StorageMode } from '@/lib/db';
import { handleRouteError } from '@/app/api/_lib/helpers';

export const dynamic = 'force-dynamic';

interface HealthCheckResponse {
  readonly status: 'healthy';
  readonly storageMode: StorageMode;
  readonly timestamp: string;
}

export async function GET() {
  const traceId = createTraceId();
  const route = '/api/health';

  try {
    const data: HealthCheckResponse = {
      status: 'healthy',
      storageMode: getStorageMode(),
      timestamp: new Date().toISOString(),
    };
    return okResponse(data, traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route);
  }
}
