import { z } from 'zod';
import { VALIDATION_CONSTANTS } from '@contracts/api';
import { AppError, createTraceId, okResponse } from '@/lib/http/response';
import { getStorageMode } from '@/lib/db';
import { signMemoryJwt } from '@/lib/security/auth';
import { handleRouteError, parseJsonBody } from '@/app/api/_lib/helpers';
import {
  attachAuthCookie,
  hasMemoryAccount,
  MEMORY_AUTH_TTL_SECONDS,
  registerMemoryAccount,
} from '@/app/api/_lib/memory-auth-store';

const RegisterRequestSchema = z
  .object({
    tenantName: z
      .string()
      .trim()
      .min(VALIDATION_CONSTANTS.TENANT_NAME_MIN_LENGTH, '工作室名稱至少需 2 個字。')
      .max(VALIDATION_CONSTANTS.TENANT_NAME_MAX_LENGTH, '工作室名稱不可超過 40 個字。')
      .optional(),
    studioName: z
      .string()
      .trim()
      .min(VALIDATION_CONSTANTS.TENANT_NAME_MIN_LENGTH, '工作室名稱至少需 2 個字。')
      .max(VALIDATION_CONSTANTS.TENANT_NAME_MAX_LENGTH, '工作室名稱不可超過 40 個字。')
      .optional(),
    email: z
      .string()
      .trim()
      .regex(VALIDATION_CONSTANTS.EMAIL_REGEX, 'Email 格式不正確。'),
    password: z
      .string()
      .regex(
        VALIDATION_CONSTANTS.PASSWORD_REGEX,
        '密碼須為 10–64 碼且包含英文字母與數字，不可含空白。',
      ),
  })
  .refine((data) => Boolean(data.tenantName || data.studioName), {
    message: '請填寫工作室名稱（2–40 字）。',
    path: ['tenantName'],
  });

interface RegisterSessionResponse {
  readonly userId: string;
  readonly tenantId: string;
  readonly email: string;
  readonly role: 'MERCHANT_OWNER';
}

export async function POST(req: Request) {
  const traceId = createTraceId();
  const route = '/api/auth/register';

  try {
    if (getStorageMode() !== 'memory') {
      throw new AppError(
        'FORBIDDEN',
        403,
        '此註冊端點僅於本地記憶體模式啟用，請使用正式認證服務註冊。',
      );
    }

    const body = await parseJsonBody(req, RegisterRequestSchema);
    const resolvedName = (body.tenantName ?? body.studioName ?? '').trim();

    if (hasMemoryAccount(body.email)) {
      throw new AppError(
        'INVALID_STATE_TRANSITION',
        409,
        '此 Email 已註冊，請改用登入。',
      );
    }

    const account = await registerMemoryAccount({
      email: body.email,
      password: body.password,
      tenantName: resolvedName,
    });

    const token = signMemoryJwt({
      sub: account.userId,
      email: account.email,
      app_metadata: {
        tenant_id: account.tenantId,
        role: account.role,
      },
      ttlSeconds: MEMORY_AUTH_TTL_SECONDS,
    });

    const data: RegisterSessionResponse = {
      userId: account.userId,
      tenantId: account.tenantId,
      email: account.email,
      role: account.role,
    };

    const res = okResponse(data, traceId, 201);
    return attachAuthCookie(res, token);
  } catch (err) {
    return handleRouteError(err, traceId, route);
  }
}
