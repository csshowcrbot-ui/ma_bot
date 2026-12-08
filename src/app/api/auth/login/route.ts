import crypto from 'node:crypto';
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
const ENV_SYS_ADMIN_USER_ID = '00000000-0000-4000-8000-000000000000';

function sha256Digest(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function matchEnvSysAdminCredentials(
  normalizedEmail: string,
  password: string,
): boolean {
  const configuredEmail = process.env.SYS_ADMIN_EMAIL?.trim().toLowerCase();
  const configuredPassword = process.env.SYS_ADMIN_PASSWORD?.trim();
  if (!configuredEmail || !configuredPassword) {
    return false;
  }
  const emailMatches = crypto.timingSafeEqual(
    sha256Digest(normalizedEmail),
    sha256Digest(configuredEmail),
  );
  const passwordMatches = crypto.timingSafeEqual(
    sha256Digest(password),
    sha256Digest(configuredPassword),
  );
  return emailMatches && passwordMatches;
}

export async function POST(req: Request) {
  const traceId = createTraceId();
  const route = '/api/auth/login';

  try {
    const body = await parseJsonBody(req, LoginRequestSchema);
    const normalizedEmail = normalizeAuthEmail(body.email);
    const mode = getStorageMode();

    // Env-based SYS_ADMIN login for memory / postgres modes (zero hardcoded credentials)
    if (
      (mode === 'memory' || mode === 'postgres') &&
      matchEnvSysAdminCredentials(normalizedEmail, body.password)
    ) {
      const token = signMemoryJwt({
        sub: ENV_SYS_ADMIN_USER_ID,
        email: normalizedEmail,
        app_metadata: {
          role: 'SYS_ADMIN',
        },
        ttlSeconds: MEMORY_AUTH_TTL_SECONDS,
      });

      const data: AuthSessionResponse = {
        userId: ENV_SYS_ADMIN_USER_ID,
        tenantId: '',
        email: normalizedEmail,
        role: 'SYS_ADMIN',
      };

      const res = okResponse(data, traceId, 200);
      return attachAuthCookie(res, token);
    }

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

    if (role === 'SYS_ADMIN') {
      const responseData: AuthSessionResponse = {
        userId: signInData.user.id,
        tenantId: typeof tenantId === 'string' ? tenantId.trim() : '',
        email: signInData.user.email ?? normalizedEmail,
        role: 'SYS_ADMIN',
      };

      const res = okResponse(responseData, traceId, 200);
      return attachSupabaseAuthCookie(
        res,
        signInData.session.access_token,
        signInData.session.expires_in ?? MEMORY_AUTH_TTL_SECONDS,
      );
    }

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
