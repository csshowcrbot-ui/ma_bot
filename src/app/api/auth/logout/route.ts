import { createTraceId, okResponse } from '@/lib/http/response';
import { handleRouteError } from '@/app/api/_lib/helpers';
import { clearAuthCookie } from '@/app/api/_lib/memory-auth-store';

interface LogoutResponse {
  readonly loggedOut: true;
}

export async function POST() {
  const traceId = createTraceId();
  const route = '/api/auth/logout';

  try {
    const data: LogoutResponse = { loggedOut: true };
    const res = okResponse(data, traceId, 200);
    return clearAuthCookie(res);
  } catch (err) {
    return handleRouteError(err, traceId, route);
  }
}
