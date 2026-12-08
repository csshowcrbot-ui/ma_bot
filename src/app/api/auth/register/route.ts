import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { PLAN_QUOTA_DEFAULTS, VALIDATION_CONSTANTS } from '@contracts/api';
import { AppError, createTraceId, okResponse } from '@/lib/http/response';
import {
  getPostgresRepository,
  getRepository,
  getStorageMode,
} from '@/lib/db';
import { signMemoryJwt } from '@/lib/security/auth';
import { logStructured } from '@/lib/security/logger';
import { handleRouteError, parseJsonBody } from '@/app/api/_lib/helpers';
import {
  attachAuthCookie,
  attachSupabaseAuthCookie,
  buildTenantSlug,
  hashPasswordWithSalt,
  hasMemoryAccount,
  MEMORY_AUTH_TTL_SECONDS,
  normalizeAuthEmail,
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

function isDuplicateEmailError(message: string, status?: number): boolean {
  if (status === 422) {
    return true;
  }
  const lower = message.toLowerCase();
  return (
    lower.includes('already been registered') ||
    lower.includes('already registered') ||
    lower.includes('already exists') ||
    lower.includes('duplicate')
  );
}

export async function POST(req: Request) {
  const traceId = createTraceId();
  const route = '/api/auth/register';

  try {
    const body = await parseJsonBody(req, RegisterRequestSchema);
    const resolvedName = (body.tenantName ?? body.studioName ?? '').trim();
    const mode = getStorageMode();

    if (mode === 'memory') {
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
    }

    if (mode === 'postgres') {
      const normalizedEmail = normalizeAuthEmail(body.email);
      const pgRepo = getPostgresRepository();

      if (await pgRepo.hasAuthUserEmail(normalizedEmail)) {
        throw new AppError(
          'INVALID_STATE_TRANSITION',
          409,
          '此 Email 已註冊，請改用登入。',
        );
      }

      const userId = crypto.randomUUID();
      const tenantId = crypto.randomUUID();
      const nowIso = new Date().toISOString();
      const passwordSalt = crypto.randomBytes(16).toString('hex');
      const passwordHash = hashPasswordWithSalt(body.password, passwordSalt);

      const createdUser = await pgRepo.registerTenantWithAuthUser({
        tenant: {
          id: tenantId,
          ownerUserId: userId,
          name: resolvedName,
          slug: buildTenantSlug(resolvedName),
          timezone: 'Asia/Taipei',
          plan: 'BASIC',
          status: 'TRIAL',
          maxStaffSlots: PLAN_QUOTA_DEFAULTS.BASIC.maxStaffSlots,
          reminderEnabled: true,
          reminderHoursBefore: 24,
          paymentNotice: '現場現金或轉帳付款，預約保留 10 分鐘。',
          faqKnowledge: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        email: normalizedEmail,
        passwordSalt,
        passwordHash,
        role: 'MERCHANT_OWNER',
      });

      const token = signMemoryJwt({
        sub: createdUser.id,
        email: createdUser.email,
        app_metadata: {
          tenant_id: createdUser.tenantId,
          role: createdUser.role,
        },
        ttlSeconds: MEMORY_AUTH_TTL_SECONDS,
      });

      const data: RegisterSessionResponse = {
        userId: createdUser.id,
        tenantId: createdUser.tenantId,
        email: createdUser.email,
        role: 'MERCHANT_OWNER',
      };

      const res = okResponse(data, traceId, 201);
      return attachAuthCookie(res, token);
    }

    // Supabase Auth + Permanent DB mode
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    if (!supabaseUrl || !serviceRoleKey || !supabaseAnonKey) {
      throw new AppError(
        'INTERNAL_SERVER_ERROR',
        500,
        '認證與資料庫服務尚未設定完成，請聯繫系統管理員。',
      );
    }

    const normalizedEmail = normalizeAuthEmail(body.email);
    const tenantId = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // STRICT SEC-01: Write role & tenant_id exclusively into app_metadata via Admin API
    const { data: createdAuth, error: createAuthError } =
      await supabaseAdmin.auth.admin.createUser({
        email: normalizedEmail,
        password: body.password,
        email_confirm: true,
        app_metadata: {
          role: 'MERCHANT_OWNER',
          tenant_id: tenantId,
        },
      });

    if (createAuthError || !createdAuth.user) {
      if (
        createAuthError &&
        isDuplicateEmailError(createAuthError.message, createAuthError.status)
      ) {
        throw new AppError(
          'INVALID_STATE_TRANSITION',
          409,
          '此 Email 已註冊，請改用登入。',
        );
      }
      logStructured({
        level: 'WARN',
        traceId,
        action: 'SUPABASE_AUTH_CREATE_USER_FAILED',
        route,
        message: createAuthError?.message ?? 'Unknown auth error',
      });
      throw new AppError(
        'UPSTREAM_SERVICE_ERROR',
        502,
        '建立帳號失敗，請稍後再試。',
      );
    }

    const userId = createdAuth.user.id;
    const repo = getRepository();

    try {
      await repo.createTenant({
        id: tenantId,
        ownerUserId: userId,
        name: resolvedName,
        slug: buildTenantSlug(resolvedName),
        timezone: 'Asia/Taipei',
        plan: 'BASIC',
        status: 'TRIAL',
        maxStaffSlots: PLAN_QUOTA_DEFAULTS.BASIC.maxStaffSlots,
        reminderEnabled: true,
        reminderHoursBefore: 24,
        paymentNotice: '現場現金或轉帳付款，預約保留 10 分鐘。',
        faqKnowledge: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    } catch (dbErr) {
      // Compensating rollback: remove orphaned Auth user if tenant DB insert fails
      try {
        await supabaseAdmin.auth.admin.deleteUser(userId);
      } catch (rollbackErr) {
        logStructured({
          level: 'CRITICAL',
          traceId,
          tenantId,
          action: 'SUPABASE_AUTH_ROLLBACK_FAILED',
          route,
          message:
            rollbackErr instanceof Error
              ? rollbackErr.message
              : 'Rollback deleteUser failed',
        });
      }
      throw dbErr;
    }

    const supabaseAnon = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: signInData, error: signInError } =
      await supabaseAnon.auth.signInWithPassword({
        email: normalizedEmail,
        password: body.password,
      });

    if (signInError || !signInData.session?.access_token) {
      throw new AppError(
        'UPSTREAM_SERVICE_ERROR',
        502,
        '帳號已建立但簽發登入階段失敗，請改用登入頁登入。',
      );
    }

    const responseData: RegisterSessionResponse = {
      userId,
      tenantId,
      email: normalizedEmail,
      role: 'MERCHANT_OWNER',
    };

    const res = okResponse(responseData, traceId, 201);
    return attachSupabaseAuthCookie(
      res,
      signInData.session.access_token,
      signInData.session.expires_in ?? MEMORY_AUTH_TTL_SECONDS,
    );
  } catch (err) {
    return handleRouteError(err, traceId, route);
  }
}
