import { z } from 'zod';
import { VALIDATION_CONSTANTS } from '@contracts/api';
import { AppError, createTraceId, okResponse } from '@/lib/http/response';
import { getStorageMode } from '@/lib/db';
import { signMemoryJwt } from '@/lib/security/auth';
import { handleRouteError, parseJsonBody } from '@/app/api/_lib/helpers';
import {
  attachAuthCookie,
  authenticateMemoryAccount,
  MEMORY_AUTH_TTL_SECONDS,
} from '@/app/api/_lib/memory-auth-store';

const LoginRequestSchema = z.object({
  email: z
    .string()
    .trim()
    .regex(VALIDATION_CONSTANTS.EMAIL_REGEX, 'Email 格式不正確。'),
  password: z.string().min(1, '請輸入密碼。').max(VALIDATION_CONSTANTS.PASSWORD_MAX_LENGTH),
});

interface AuthSessionResponse {
  readonly userId: string;
  readonly tenantId: string;
  readonly email: string;
  readonly role: 'MERCHANT_OWNER';
}

export async function POST(req: Request) {
  const traceId = createTraceId();
  const route = '/api/auth/login';

  try {
    if (getStorageMode() !== 'memory') {
      throw new AppError(
        'FORBIDDEN',
        403,
        '此登入端點僅於本地記憶體模式啟用，請使用正式認證服務登入。',
      );
    }

    const body = await parseJsonBody(req, LoginRequestSchema);
    const account = authenticateMemoryAccount(body.email, body.password);
    if (!account) {
      // Generic message to prevent account enumeration
      throw new AppError('UNAUTHORIZED', 401, 'Email 或密碼不正確，請重新確認。');
    }

    const token = signMemoryJwt({
      sub: account.userId,
      email: account.email,
      app_metadata: {
        tenant_id: account.tenantId,
        role: account.role,
      },
      ttlSeconds: MEMORY_AUTH_TTL_SECONDS,
    });

    const data: AuthSessionResponse = {
      userId: account.userId,
      tenantId: account.tenantId,
      email: account.email,
      role: account.role,
    };

    const res = okResponse(data, traceId, 200);
    return attachAuthCookie(res, token);
  } catch (err) {
    return handleRouteError(err, traceId, route);
  }
}
