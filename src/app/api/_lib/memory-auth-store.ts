import crypto from 'node:crypto';
import type { NextResponse } from 'next/server';
import { PLAN_QUOTA_DEFAULTS } from '@contracts/api';
import {
  DEMO_OWNER_USER_ID,
  DEMO_TENANT_ID,
  getRepository,
} from '@/lib/db';

export interface MemoryAuthAccount {
  readonly userId: string;
  readonly tenantId: string;
  readonly email: string;
  readonly passwordSalt: string;
  readonly passwordHash: string;
  readonly role: 'MERCHANT_OWNER';
}

export const MEMORY_AUTH_COOKIE_NAME = 'bookmate_access_token';
export const SUPABASE_AUTH_COOKIE_NAME = 'sb-access-token';
export const MEMORY_AUTH_TTL_SECONDS = 3600;
export const DEMO_LOGIN_EMAIL = 'demo@bookmate.tw';
const DEMO_LOGIN_PASSWORD_SEED = 'DemoPass1234';

interface GlobalMemoryAuthHolder {
  __bookmateMemoryAuthAccounts?: Map<string, MemoryAuthAccount>;
}

const SCRYPT_KEY_LENGTH = 32;

export function hashPasswordWithSalt(password: string, salt: string): string {
  return crypto
    .scryptSync(password, salt, SCRYPT_KEY_LENGTH)
    .toString('hex');
}

export function verifyPasswordHash(
  password: string,
  salt: string,
  expectedHashHex: string,
): boolean {
  const actual = Buffer.from(hashPasswordWithSalt(password, salt), 'hex');
  const expected = Buffer.from(expectedHashHex, 'hex');
  if (actual.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(actual, expected);
}

function getAccountsMap(): Map<string, MemoryAuthAccount> {
  const holder = globalThis as GlobalMemoryAuthHolder;
  if (!holder.__bookmateMemoryAuthAccounts) {
    const map = new Map<string, MemoryAuthAccount>();
    const demoSalt = crypto.randomBytes(16).toString('hex');
    map.set(DEMO_LOGIN_EMAIL, {
      userId: DEMO_OWNER_USER_ID,
      tenantId: DEMO_TENANT_ID,
      email: DEMO_LOGIN_EMAIL,
      passwordSalt: demoSalt,
      passwordHash: hashPasswordWithSalt(DEMO_LOGIN_PASSWORD_SEED, demoSalt),
      role: 'MERCHANT_OWNER',
    });
    holder.__bookmateMemoryAuthAccounts = map;
  }
  return holder.__bookmateMemoryAuthAccounts;
}

export function normalizeAuthEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function authenticateMemoryAccount(
  email: string,
  password: string,
): MemoryAuthAccount | null {
  const normalizedEmail = normalizeAuthEmail(email);
  const account = getAccountsMap().get(normalizedEmail);
  if (!account) {
    return null;
  }
  if (!verifyPasswordHash(password, account.passwordSalt, account.passwordHash)) {
    return null;
  }
  return account;
}

export function hasMemoryAccount(email: string): boolean {
  return getAccountsMap().has(normalizeAuthEmail(email));
}

export function findMemoryAccountByEmail(
  email: string,
): MemoryAuthAccount | null {
  return getAccountsMap().get(normalizeAuthEmail(email)) ?? null;
}

export function buildTenantSlug(tenantName: string): string {
  const ascii = tenantName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  const suffix = crypto.randomBytes(3).toString('hex');
  return ascii.length > 0 ? `${ascii}-${suffix}` : `studio-${suffix}`;
}

export async function registerMemoryAccount(params: {
  readonly email: string;
  readonly password: string;
  readonly tenantName: string;
}): Promise<MemoryAuthAccount> {
  const normalizedEmail = normalizeAuthEmail(params.email);
  const map = getAccountsMap();
  const userId = crypto.randomUUID();
  const tenantId = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  const repo = getRepository();
  await repo.createTenant({
    id: tenantId,
    ownerUserId: userId,
    name: params.tenantName.trim(),
    slug: buildTenantSlug(params.tenantName),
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

  const salt = crypto.randomBytes(16).toString('hex');
  const account: MemoryAuthAccount = {
    userId,
    tenantId,
    email: normalizedEmail,
    passwordSalt: salt,
    passwordHash: hashPasswordWithSalt(params.password, salt),
    role: 'MERCHANT_OWNER',
  };
  map.set(normalizedEmail, account);
  return account;
}

export function attachAuthCookie<T>(
  res: NextResponse<T>,
  jwtToken: string,
): NextResponse<T> {
  res.cookies.set(MEMORY_AUTH_COOKIE_NAME, jwtToken, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: process.env.NODE_ENV === 'production',
    maxAge: MEMORY_AUTH_TTL_SECONDS,
  });
  return res;
}

export function attachSupabaseAuthCookie<T>(
  res: NextResponse<T>,
  accessToken: string,
  maxAgeSeconds: number = MEMORY_AUTH_TTL_SECONDS,
): NextResponse<T> {
  res.cookies.set(SUPABASE_AUTH_COOKIE_NAME, accessToken, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: process.env.NODE_ENV === 'production',
    maxAge: maxAgeSeconds,
  });
  return res;
}

export function clearAuthCookie<T>(res: NextResponse<T>): NextResponse<T> {
  const cookieOpts = {
    httpOnly: true,
    sameSite: 'lax' as const,
    path: '/',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 0,
  };
  res.cookies.set(MEMORY_AUTH_COOKIE_NAME, '', cookieOpts);
  res.cookies.set(SUPABASE_AUTH_COOKIE_NAME, '', cookieOpts);
  return res;
}
