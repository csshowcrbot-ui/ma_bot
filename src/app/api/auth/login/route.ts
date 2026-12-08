import { createClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { VALIDATION_CONSTANTS } from '@contracts/api';
import { AppError, createTraceId, okResponse } from '@/lib/http/response';
import { getPostgresRepository, getStorageMode } from '@/lib/db';
import { signMemoryJwt } from '@/lib/security/auth';
import { handleRouteError, parseJsonBody } from '@/app/api/_lib/helpers';
import {
  attachAuthCookie,
  attachSupabaseAuthCookie,
  authenticateMemoryAccount,
  MEMORY_AUTH_TTL_SECONDS,
  normalizeAuthEmail,
  verifyPasswordHash,
} from '@/app/api/_lib/memory-auth-store';

const LoginRequestSchema = z.object({
  email: z
    .string()
    .trim()
    .regex(VALIDATION_CONSTANTS.EMAIL_REGEX, 'Email 格式不正確。'),
  password: z
    .string()
    .min(1, '請輸入密碼。')
    .max(VALIDATION_CONSTANTS.PASSWORD_MAX_LENGTH),
});

interface AuthSessionResponse {
  readonly userId: string;
  readonly tenantId: string;
  readonly email: string;
  readonly role: 'MERCHANT_OWNER' | 'SYS_ADMIN';
}

const GENERIC_LOGIN_ERROR = 'Email 或密碼不正確，請重新確認。';

export async function POST(req: Request) {
  const traceId = createTraceId();
  const route = '/api/auth/login';

  try {
    const body = await parseJsonBody(req, LoginRequestSchema);
    const mode = getStorageMode();

    if (mode === 'memory') {
      const account = authenticateMemoryAccount(body.email, body.password);
      if (!account) {
        // Generic message to prevent account enumeration
        throw new AppError('UNAUTHORIZED', 401, GENERIC_LOGIN_ERROR);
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
    }

    if (mode === 'postgres') {
      const normalizedEmail = normalizeAuthEmail(body.email);
      const pgRepo = getPostgresRepository();
      const user = await pgRepo.findAuthUserByEmail(normalizedEmail);
      if (
        !user ||
        !verifyPasswordHash(body.password, user.passwordSalt, user.passwordHash)
      ) {
        // Generic message to prevent account enumeration
        throw new AppError('UNAUTHORIZED', 401, GENERIC_LOGIN_ERROR);
      }

      const token = signMemoryJwt({
        sub: user.id,
        email: user.email,
        app_metadata: {
          tenant_id: user.tenantId,
          role: user.role,
        },
        ttlSeconds: MEMORY_AUTH_TTL_SECONDS,
      });

      const data: AuthSessionResponse = {
        userId: user.id,
        tenantId: user.tenantId,
        email: user.email,
        role: user.role,
      };

      const res = okResponse(data, traceId, 200);
      return attachAuthCookie(res, token);
    }

    // Supabase Auth mode
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!supabaseUrl || !supabaseAnonKey) {
      throw new AppError(
        'INTERNAL_SERVER_ERROR',
        500,
        '認證服務尚未設定完成，請聯繫系統管理員。',
      );
    }

    const normalizedEmail = normalizeAuthEmail(body.email);
    const supabase = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: signInData, error: signInError } =
      await supabase.auth.signInWithPassword({
        email: normalizedEmail,
        password: body.password,
      });

    if (signInError || !signInData.session?.access_token || !signInData.user) {
      // Generic message to prevent account enumeration
      throw new AppError('UNAUTHORIZED', 401, GENERIC_LOGIN_ERROR);
    }

    // STRICT SEC-01: Only read app_metadata; never trust user_metadata
    const appMeta = (signInData.user.app_metadata ?? {}) as Record<
      string,
      unknown
    >;
    const role = appMeta['role'];
    const tenantId = appMeta['tenant_id'];

    if (
      role !== 'MERCHANT_OWNER' ||
      typeof tenantId !== 'string' ||
      tenantId.trim().length === 0
    ) {
      throw new AppError(
        'FORBIDDEN',
        403,
        '此帳號尚未綁定店家管理權限，請聯繫客服協助處理。',
      );
    }

    const responseData: AuthSessionResponse = {
      userId: signInData.user.id,
      tenantId: tenantId.trim(),
      email: signInData.user.email ?? normalizedEmail,
      role: 'MERCHANT_OWNER',
    };

    const res = okResponse(responseData, traceId, 200);
    return attachSupabaseAuthCookie(
      res,
      signInData.session.access_token,
      signInData.session.expires_in ?? MEMORY_AUTH_TTL_SECONDS,
    );
  } catch (err) {
    return handleRouteError(err, traceId, route);
  }
}
