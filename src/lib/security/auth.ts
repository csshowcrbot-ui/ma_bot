import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import type { UserRole } from '@contracts/api';
import { AppError } from '@/lib/http/response';
import { safeEqual } from '@/lib/security/crypto';
import { getStorageMode } from '@/lib/db';

export interface VerifiedMerchantContext {
  readonly userId: string;
  readonly tenantId: string;
  readonly role: 'MERCHANT_OWNER';
  readonly email?: string;
}

export interface VerifiedAdminContext {
  readonly userId: string;
  readonly role: 'SYS_ADMIN';
  readonly email?: string;
}

export interface MemoryJwtAppMetadata {
  readonly tenant_id?: string;
  readonly role?: UserRole;
}

export interface MemoryJwtPayload {
  readonly sub: string;
  readonly email?: string;
  readonly exp: number;
  readonly iat?: number;
  readonly jti?: string;
  readonly sid?: string;
  readonly app_metadata?: MemoryJwtAppMetadata;
  /**
   * Explicitly typed as unknown so callers/tests can pass spoofed user_metadata,
   * while auth verification strictly ignores it (SEC-01).
   */
  readonly user_metadata?: Readonly<Record<string, unknown>>;
}

declare global {
  // eslint-disable-next-line no-var
  var __bookmateJwtSecret: string | undefined;
  // eslint-disable-next-line no-var
  var __bookmateRevokedRefreshTokens: Map<string, string> | undefined;
  // eslint-disable-next-line no-var
  var __bookmateRevokedUserSessions: Set<string> | undefined;
}

// In-memory revocation store for Refresh Token Rotation (RTR) replay detection (SEC-01)
const revokedRefreshTokens: Map<string, string> =
  globalThis.__bookmateRevokedRefreshTokens ??
  (globalThis.__bookmateRevokedRefreshTokens = new Map<string, string>());
const revokedUserSessions: Set<string> =
  globalThis.__bookmateRevokedUserSessions ??
  (globalThis.__bookmateRevokedUserSessions = new Set<string>());

/**
 * Returns true when authentication uses local HS256 JWT signed with AUTH_JWT_SECRET
 * (`memory` or standalone `postgres` mode), and false when delegating to Supabase Auth.
 */
export function usesHmacJwtAuth(): boolean {
  const mode = getStorageMode();
  return mode === 'memory' || mode === 'postgres';
}

function getHmacJwtSecret(): string {
  const configured =
    process.env.AUTH_JWT_SECRET ?? process.env.SUPABASE_JWT_SECRET;
  if (configured && configured.trim().length > 0) {
    return configured.trim();
  }
  if (process.env.NODE_ENV === 'production') {
    throw new AppError(
      'UNAUTHORIZED',
      401,
      '認證金鑰未設定，無法驗證存取憑證。',
    );
  }
  if (!globalThis.__bookmateJwtSecret) {
    globalThis.__bookmateJwtSecret = crypto.randomBytes(32).toString('hex');
  }
  return globalThis.__bookmateJwtSecret;
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLength = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(padLength), 'base64');
}

/**
 * Sign an HS256 JWT for local memory-mode auth and automated SEC-01 tests.
 */
export function signMemoryJwt(
  payload: Omit<MemoryJwtPayload, 'iat' | 'exp'> & {
    readonly exp?: number;
    readonly ttlSeconds?: number;
  },
  secretOverride?: string,
): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const exp =
    payload.exp ?? nowSec + (payload.ttlSeconds ?? 900); // default 15 min
  const header = { alg: 'HS256', typ: 'JWT' };
  const fullPayload: MemoryJwtPayload = {
    sub: payload.sub,
    ...(payload.email !== undefined ? { email: payload.email } : {}),
    ...(payload.jti !== undefined ? { jti: payload.jti } : {}),
    ...(payload.sid !== undefined ? { sid: payload.sid } : {}),
    ...(payload.app_metadata !== undefined
      ? { app_metadata: payload.app_metadata }
      : {}),
    ...(payload.user_metadata !== undefined
      ? { user_metadata: payload.user_metadata }
      : {}),
    iat: nowSec,
    exp,
  };

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(fullPayload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const secret = secretOverride ?? getHmacJwtSecret();
  const signature = crypto
    .createHmac('sha256', secret)
    .update(signingInput, 'utf8')
    .digest();

  return `${signingInput}.${base64UrlEncode(signature)}`;
}

/**
 * Mark a refresh token as rotated/revoked.
 */
export function revokeRefreshToken(tokenId: string, userId: string): void {
  revokedRefreshTokens.set(tokenId, userId);
}

/**
 * Detect Refresh Token Rotation (RTR) replay:
 * If a previously revoked refresh token is presented again, immediately revoke
 * all active sessions for that user and throw 401 UNAUTHORIZED (SEC-01).
 */
export function detectRefreshTokenReplay(tokenId: string): void {
  const compromisedUserId = revokedRefreshTokens.get(tokenId);
  if (compromisedUserId) {
    revokedUserSessions.add(compromisedUserId);
    throw new AppError(
      'UNAUTHORIZED',
      401,
      '偵測到已作廢的 Refresh Token 重放，已立即撤銷所有登入會話。',
    );
  }
}

export function isUserSessionRevoked(userId: string): boolean {
  return revokedUserSessions.has(userId);
}

export function resetAuthRevocationState(): void {
  revokedRefreshTokens.clear();
  revokedUserSessions.clear();
}

function parseCookieHeader(cookieHeader: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!cookieHeader) {
    return map;
  }
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) {
      continue;
    }
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key.length > 0 && val.length > 0) {
      map.set(key, decodeURIComponent(val));
    }
  }
  return map;
}

export function extractBearerOrCookieToken(req: Request): string | null {
  const authHeader = req.headers.get('authorization');
  if (authHeader) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (match && match[1]) {
      return match[1].trim();
    }
    return null;
  }

  const cookies = parseCookieHeader(req.headers.get('cookie'));
  return (
    cookies.get('sb-access-token') ??
    cookies.get('bookmate_access_token') ??
    null
  );
}

function verifyHmacJwt(token: string): MemoryJwtPayload {
  const segments = token.split('.');
  if (segments.length !== 3) {
    throw new AppError('UNAUTHORIZED', 401, '無效的存取憑證格式。');
  }
  const [encodedHeader, encodedPayload, encodedSig] = segments;
  if (!encodedHeader || !encodedPayload || !encodedSig) {
    throw new AppError('UNAUTHORIZED', 401, '無效的存取憑證結構。');
  }

  let header: { alg?: unknown };
  try {
    header = JSON.parse(base64UrlDecode(encodedHeader).toString('utf8')) as {
      alg?: unknown;
    };
  } catch {
    throw new AppError('UNAUTHORIZED', 401, '存取憑證標頭解析失敗。');
  }

  if (header.alg !== 'HS256') {
    throw new AppError('UNAUTHORIZED', 401, '不支援的存取憑證簽章演算法。');
  }

  const secret = getHmacJwtSecret();
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', secret).update(signingInput, 'utf8').digest(),
  );

  if (!safeEqual(encodedSig, expectedSig)) {
    throw new AppError('UNAUTHORIZED', 401, '存取憑證簽章驗證失敗。');
  }

  let payload: MemoryJwtPayload;
  try {
    payload = JSON.parse(
      base64UrlDecode(encodedPayload).toString('utf8'),
    ) as MemoryJwtPayload;
  } catch {
    throw new AppError('UNAUTHORIZED', 401, '存取憑證內容解析失敗。');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new AppError('UNAUTHORIZED', 401, '存取憑證已過期，請重新登入。');
  }

  if (typeof payload.sub !== 'string' || payload.sub.trim().length === 0) {
    throw new AppError('UNAUTHORIZED', 401, '存取憑證缺少使用者識別碼。');
  }

  if (isUserSessionRevoked(payload.sub)) {
    throw new AppError('UNAUTHORIZED', 401, '此帳號會話已被撤銷，請重新登入。');
  }

  return payload;
}

interface VerifiedRawClaims {
  readonly sub: string;
  readonly email?: string;
  readonly appMetadataRole: unknown;
  readonly appMetadataTenantId: unknown;
}

async function verifyAccessTokenClaims(token: string): Promise<VerifiedRawClaims> {
  if (usesHmacJwtAuth()) {
    const payload = verifyHmacJwt(token);
    return {
      sub: payload.sub,
      email: payload.email,
      // STRICT SEC-01: Only trust app_metadata, completely ignore user_metadata
      appMetadataRole: payload.app_metadata?.role,
      appMetadataTenantId: payload.app_metadata?.tenant_id,
    };
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) {
    throw new AppError(
      'UNAUTHORIZED',
      401,
      '認證服務尚未設定完成，請聯繫系統管理員。',
    );
  }

  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) {
    throw new AppError('UNAUTHORIZED', 401, '存取憑證無效或已過期。');
  }

  if (isUserSessionRevoked(data.user.id)) {
    throw new AppError('UNAUTHORIZED', 401, '此帳號會話已被撤銷，請重新登入。');
  }

  // STRICT SEC-01: Only read app_metadata; never read user_metadata
  const appMeta = (data.user.app_metadata ?? {}) as Record<string, unknown>;
  return {
    sub: data.user.id,
    email: data.user.email,
    appMetadataRole: appMeta['role'],
    appMetadataTenantId: appMeta['tenant_id'],
  };
}

/**
 * Verify merchant authentication & authorization.
 * Strictly trusts only `app_metadata.tenant_id` and `app_metadata.role === 'MERCHANT_OWNER'`.
 */
export async function verifyMerchantAuth(
  req: Request,
): Promise<VerifiedMerchantContext> {
  const token = extractBearerOrCookieToken(req);
  if (!token) {
    throw new AppError('UNAUTHORIZED', 401, '請先登入店家管理帳號。');
  }

  const claims = await verifyAccessTokenClaims(token);

  if (claims.appMetadataRole !== 'MERCHANT_OWNER') {
    throw new AppError('FORBIDDEN', 403, '無權限存取店家管理資源。');
  }

  if (
    typeof claims.appMetadataTenantId !== 'string' ||
    claims.appMetadataTenantId.trim().length === 0
  ) {
    throw new AppError('UNAUTHORIZED', 401, '存取憑證缺少有效的租戶識別碼。');
  }

  return {
    userId: claims.sub,
    tenantId: claims.appMetadataTenantId.trim(),
    role: 'MERCHANT_OWNER',
    email: claims.email,
  };
}

/**
 * Verify platform admin authentication & authorization (`app_metadata.role === 'SYS_ADMIN'`).
 */
export async function verifyAdminAuth(
  req: Request,
): Promise<VerifiedAdminContext> {
  const token = extractBearerOrCookieToken(req);
  if (!token) {
    throw new AppError('UNAUTHORIZED', 401, '請先登入平台管理員帳號。');
  }

  const claims = await verifyAccessTokenClaims(token);

  if (claims.appMetadataRole !== 'SYS_ADMIN') {
    throw new AppError('FORBIDDEN', 403, '僅限平台系統管理員存取此端點。');
  }

  return {
    userId: claims.sub,
    role: 'SYS_ADMIN',
    email: claims.email,
  };
}

/**
 * Constant-time verification of `Authorization: Bearer <CRON_SECRET>`.
 */
export function verifyCronSecret(req: Request): void {
  const expected = process.env.CRON_SECRET;
  if (!expected || expected.trim().length === 0) {
    throw new AppError('UNAUTHORIZED', 401, '排程密鑰未設定。');
  }

  const authHeader = req.headers.get('authorization');
  if (!authHeader) {
    throw new AppError('UNAUTHORIZED', 401, '缺少排程驗證標頭。');
  }

  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const provided = match?.[1]?.trim();
  if (!provided || !safeEqual(provided, expected.trim())) {
    throw new AppError('UNAUTHORIZED', 401, '排程驗證密鑰無效。');
  }
}
