import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { PLAN_QUOTA_DEFAULTS, VALIDATION_CONSTANTS } from '@contracts/api';
import { getPostgresRepository, getStorageMode } from '@/lib/db';
import { signMemoryJwt } from '@/lib/security/auth';
import { safeEqual } from '@/lib/security/crypto';
import { logStructured } from '@/lib/security/logger';
import { createTraceId } from '@/lib/http/response';
import {
  attachAuthCookie,
  buildTenantSlug,
  findMemoryAccountByEmail,
  hashPasswordWithSalt,
  MEMORY_AUTH_TTL_SECONDS,
  normalizeAuthEmail,
  registerMemoryAccount,
} from '@/app/api/_lib/memory-auth-store';

export const dynamic = 'force-dynamic';

const OAUTH_STATE_COOKIE_NAME = 'bookmate_oauth_state';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_ENDPOINT =
  'https://openidconnect.googleapis.com/v1/userinfo';
const ENV_SYS_ADMIN_USER_ID = '00000000-0000-4000-8000-000000000000';

const OAuthStatePayloadSchema = z.object({
  state: z.string().min(16),
  codeVerifier: z.string().min(16),
});

const GoogleTokenResponseSchema = z.object({
  access_token: z.string().min(1),
});

const GoogleUserInfoSchema = z.object({
  email: z.string().email(),
  email_verified: z.boolean().optional(),
  name: z.string().optional(),
});

function resolvePublicOrigin(req: Request): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured && configured.length > 0) {
    return configured.replace(/\/$/, '');
  }
  return new URL(req.url).origin;
}

function readCookieValue(req: Request, name: string): string | null {
  const header = req.headers.get('cookie');
  if (!header) {
    return null;
  }
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) {
      continue;
    }
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

function clearOAuthStateCookie<T>(res: NextResponse<T>): NextResponse<T> {
  res.cookies.set(OAUTH_STATE_COOKIE_NAME, '', {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 0,
  });
  return res;
}

function redirectToLoginError(
  publicOrigin: string,
  errorCode: 'not_configured' | 'cancelled' | 'unverified_email' | 'failed',
): NextResponse {
  const target = new URL(`/login?oauth_error=${errorCode}`, publicOrigin);
  return clearOAuthStateCookie(NextResponse.redirect(target, 302));
}

function matchEnvSysAdminEmail(normalizedEmail: string): boolean {
  const configuredEmail = process.env.SYS_ADMIN_EMAIL?.trim().toLowerCase();
  if (!configuredEmail) {
    return false;
  }
  const actualDigest = crypto
    .createHash('sha256')
    .update(normalizedEmail, 'utf8')
    .digest();
  const expectedDigest = crypto
    .createHash('sha256')
    .update(configuredEmail, 'utf8')
    .digest();
  return crypto.timingSafeEqual(actualDigest, expectedDigest);
}

function buildDefaultStudioName(
  displayName: string | undefined,
  email: string,
): string {
  const cleanedName = displayName?.trim() ?? '';
  const emailPrefix = (email.split('@')[0] ?? '美業').trim();
  const base = cleanedName.length > 0 ? cleanedName : emailPrefix;
  const candidate = `${base} 工作室`.slice(
    0,
    VALIDATION_CONSTANTS.TENANT_NAME_MAX_LENGTH,
  );
  if (candidate.trim().length < VALIDATION_CONSTANTS.TENANT_NAME_MIN_LENGTH) {
    return '美業工作室';
  }
  return candidate.trim();
}

export async function GET(req: Request) {
  const traceId = createTraceId();
  const route = '/api/auth/google/callback';
  const publicOrigin = resolvePublicOrigin(req);

  try {
    const reqUrl = new URL(req.url);
    const oauthError = reqUrl.searchParams.get('error');
    if (oauthError) {
      return redirectToLoginError(publicOrigin, 'cancelled');
    }

    const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      return redirectToLoginError(publicOrigin, 'not_configured');
    }

    const code = reqUrl.searchParams.get('code')?.trim();
    const state = reqUrl.searchParams.get('state')?.trim();
    const rawStateCookie = readCookieValue(req, OAUTH_STATE_COOKIE_NAME);

    if (!code || !state || !rawStateCookie) {
      return redirectToLoginError(publicOrigin, 'failed');
    }

    let decodedStatePayload: unknown;
    try {
      decodedStatePayload = JSON.parse(
        Buffer.from(rawStateCookie, 'base64url').toString('utf8'),
      );
    } catch {
      return redirectToLoginError(publicOrigin, 'failed');
    }

    const parsedState = OAuthStatePayloadSchema.safeParse(decodedStatePayload);
    if (!parsedState.success || !safeEqual(state, parsedState.data.state)) {
      return redirectToLoginError(publicOrigin, 'failed');
    }

    // Exchange Authorization Code + PKCE verifier for Google access token
    const redirectUri = `${publicOrigin}/api/auth/google/callback`;
    const tokenForm = new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: parsedState.data.codeVerifier,
    });

    const tokenRes = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: tokenForm.toString(),
    });

    if (!tokenRes.ok) {
      logStructured({
        level: 'WARN',
        traceId,
        action: 'GOOGLE_OAUTH_TOKEN_EXCHANGE_FAILED',
        route,
        details: { status: tokenRes.status },
      });
      return redirectToLoginError(publicOrigin, 'failed');
    }

    const tokenJson: unknown = await tokenRes.json();
    const parsedToken = GoogleTokenResponseSchema.safeParse(tokenJson);
    if (!parsedToken.success) {
      return redirectToLoginError(publicOrigin, 'failed');
    }

    // Fetch Google OIDC userinfo
    const userInfoRes = await fetch(GOOGLE_USERINFO_ENDPOINT, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${parsedToken.data.access_token}`,
      },
    });

    if (!userInfoRes.ok) {
      logStructured({
        level: 'WARN',
        traceId,
        action: 'GOOGLE_OAUTH_USERINFO_FAILED',
        route,
        details: { status: userInfoRes.status },
      });
      return redirectToLoginError(publicOrigin, 'failed');
    }

    const userInfoJson: unknown = await userInfoRes.json();
    const parsedUser = GoogleUserInfoSchema.safeParse(userInfoJson);
    if (!parsedUser.success) {
      return redirectToLoginError(publicOrigin, 'failed');
    }

    if (parsedUser.data.email_verified !== true) {
      return redirectToLoginError(publicOrigin, 'unverified_email');
    }

    const normalizedEmail = normalizeAuthEmail(parsedUser.data.email);
    const mode = getStorageMode();

    // Check SYS_ADMIN email override (env-based, constant-time)
    if (
      (mode === 'memory' || mode === 'postgres') &&
      matchEnvSysAdminEmail(normalizedEmail)
    ) {
      const token = signMemoryJwt({
        sub: ENV_SYS_ADMIN_USER_ID,
        email: normalizedEmail,
        app_metadata: {
          role: 'SYS_ADMIN',
        },
        ttlSeconds: MEMORY_AUTH_TTL_SECONDS,
      });

      const res = NextResponse.redirect(new URL('/admin', publicOrigin), 302);
      clearOAuthStateCookie(res);
      return attachAuthCookie(res, token);
    }

    const studioName = buildDefaultStudioName(
      parsedUser.data.name,
      normalizedEmail,
    );

    if (mode === 'postgres') {
      const pgRepo = getPostgresRepository();
      let user = await pgRepo.findAuthUserByEmail(normalizedEmail);

      if (!user) {
        const userId = crypto.randomUUID();
        const tenantId = crypto.randomUUID();
        const nowIso = new Date().toISOString();
        const randomPassword = crypto.randomBytes(32).toString('hex');
        const passwordSalt = crypto.randomBytes(16).toString('hex');
        const passwordHash = hashPasswordWithSalt(randomPassword, passwordSalt);

        user = await pgRepo.registerTenantWithAuthUser({
          tenant: {
            id: tenantId,
            ownerUserId: userId,
            name: studioName,
            slug: buildTenantSlug(studioName),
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

      const targetPath = user.role === 'SYS_ADMIN' ? '/admin' : '/dashboard';
      const res = NextResponse.redirect(
        new URL(targetPath, publicOrigin),
        302,
      );
      clearOAuthStateCookie(res);
      return attachAuthCookie(res, token);
    }

    if (mode === 'memory') {
      let account = findMemoryAccountByEmail(normalizedEmail);
      if (!account) {
        const randomPassword = crypto.randomBytes(32).toString('hex');
        account = await registerMemoryAccount({
          email: normalizedEmail,
          password: randomPassword,
          tenantName: studioName,
        });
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

      const res = NextResponse.redirect(
        new URL('/dashboard', publicOrigin),
        302,
      );
      clearOAuthStateCookie(res);
      return attachAuthCookie(res, token);
    }

    return redirectToLoginError(publicOrigin, 'not_configured');
  } catch (err) {
    logStructured({
      level: 'WARN',
      traceId,
      action: 'GOOGLE_OAUTH_CALLBACK_EXCEPTION',
      route,
      message: err instanceof Error ? err.message : 'OAuth callback error',
    });
    return redirectToLoginError(publicOrigin, 'failed');
  }
}
