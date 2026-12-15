import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEMO_TENANT_ID, resetMemoryRepository } from '@/lib/db';
import { resetAuthRevocationState } from '@/lib/security/auth';
import { POST as postLogin } from '@/app/api/auth/login/route';
import { POST as postLogout } from '@/app/api/auth/logout/route';
import { GET as getDashboardMetrics } from '@/app/api/merchant/dashboard/metrics/route';
import { GET as getMerchantTenant } from '@/app/api/merchant/tenant/route';
import { GET as getMerchantServices } from '@/app/api/merchant/services/route';
import { GET as getAdminTenants } from '@/app/api/admin/tenants/route';
import { PATCH as patchAdminTenantPlan } from '@/app/api/admin/tenants/[tenantId]/plan/route';
import { GET as getGoogleOAuthStart } from '@/app/api/auth/google/route';
import { GET as getGoogleOAuthCallback } from '@/app/api/auth/google/callback/route';

function extractCookiePair(setCookieHeader: string | null): string | null {
  if (!setCookieHeader) {
    return null;
  }
  const match = /bookmate_access_token=([^;]+)/.exec(setCookieHeader);
  return match ? `bookmate_access_token=${match[1]}` : null;
}

describe('Local Memory-Mode Auth Session Regression (/api/auth/* -> /api/merchant/* & /api/admin/*)', () => {
  const originalAdminEmail = process.env.SYS_ADMIN_EMAIL;
  const originalAdminPassword = process.env.SYS_ADMIN_PASSWORD;
  const originalGoogleClientId = process.env.GOOGLE_CLIENT_ID;
  const originalGoogleClientSecret = process.env.GOOGLE_CLIENT_SECRET;

  beforeEach(() => {
    process.env.STORAGE_MODE = 'memory';
    delete process.env.AUTH_JWT_SECRET;
    delete process.env.SYS_ADMIN_EMAIL;
    delete process.env.SYS_ADMIN_PASSWORD;
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    resetAuthRevocationState();
    resetMemoryRepository({ seedDemoData: true });
  });

  afterEach(() => {
    if (originalAdminEmail === undefined) {
      delete process.env.SYS_ADMIN_EMAIL;
    } else {
      process.env.SYS_ADMIN_EMAIL = originalAdminEmail;
    }
    if (originalAdminPassword === undefined) {
      delete process.env.SYS_ADMIN_PASSWORD;
    } else {
      process.env.SYS_ADMIN_PASSWORD = originalAdminPassword;
    }
    if (originalGoogleClientId === undefined) {
      delete process.env.GOOGLE_CLIENT_ID;
    } else {
      process.env.GOOGLE_CLIENT_ID = originalGoogleClientId;
    }
    if (originalGoogleClientSecret === undefined) {
      delete process.env.GOOGLE_CLIENT_SECRET;
    } else {
      process.env.GOOGLE_CLIENT_SECRET = originalGoogleClientSecret;
    }
  });

  it('logs in demo@bookmate.tw / DemoPass1234, sets HttpOnly cookie, and accesses dashboard/tenant/services', async () => {
    const loginRes = await postLogin(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'demo@bookmate.tw',
          password: 'DemoPass1234',
        }),
      }),
    );

    expect(loginRes.status).toBe(200);
    const setCookie = loginRes.headers.get('set-cookie');
    expect(setCookie).toContain('bookmate_access_token=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toMatch(/SameSite=Lax/i);

    const cookieHeader = extractCookiePair(setCookie);
    expect(cookieHeader).not.toBeNull();

    const loginJson = (await loginRes.json()) as {
      ok: boolean;
      data: { tenantId: string; email: string; role: string };
    };
    expect(loginJson.ok).toBe(true);
    expect(loginJson.data.tenantId).toBe(DEMO_TENANT_ID);
    expect(loginJson.data.email).toBe('demo@bookmate.tw');
    expect(loginJson.data.role).toBe('MERCHANT_OWNER');

    // 1. GET /api/merchant/dashboard/metrics with Cookie
    const metricsRes = await getDashboardMetrics(
      new Request('http://localhost/api/merchant/dashboard/metrics', {
        headers: { Cookie: cookieHeader! },
      }),
    );
    expect(metricsRes.status).toBe(200);
    const metricsJson = (await metricsRes.json()) as {
      ok: boolean;
      data: { month: string; totalBookings: number };
    };
    expect(metricsJson.ok).toBe(true);
    expect(metricsJson.data.month).toMatch(/^\d{4}-\d{2}$/);
    expect(typeof metricsJson.data.totalBookings).toBe('number');

    // 2. GET /api/merchant/tenant with Cookie
    const tenantRes = await getMerchantTenant(
      new Request('http://localhost/api/merchant/tenant', {
        headers: { Cookie: cookieHeader! },
      }),
    );
    expect(tenantRes.status).toBe(200);
    const tenantJson = (await tenantRes.json()) as {
      ok: boolean;
      data: { id: string; name: string };
    };
    expect(tenantJson.ok).toBe(true);
    expect(tenantJson.data.id).toBe(DEMO_TENANT_ID);
    expect(tenantJson.data.name.length).toBeGreaterThan(0);

    // 3. GET /api/merchant/services with Cookie
    const servicesRes = await getMerchantServices(
      new Request('http://localhost/api/merchant/services', {
        headers: { Cookie: cookieHeader! },
      }),
    );
    expect(servicesRes.status).toBe(200);
    const servicesJson = (await servicesRes.json()) as {
      ok: boolean;
      data: { services: Array<{ id: string; name: string }> };
    };
    expect(servicesJson.ok).toBe(true);
    expect(servicesJson.data.services.length).toBeGreaterThan(0);

    // 4. Merchant cookie calling GET /api/admin/tenants MUST still be rejected with 403
    const merchantToAdminRes = await getAdminTenants(
      new Request('http://localhost/api/admin/tenants', {
        headers: { Cookie: cookieHeader! },
      }),
    );
    expect(merchantToAdminRes.status).toBe(403);
  });

  it('logs in SYS_ADMIN via env credentials, accesses /api/admin/tenants & PATCH plan, and rejects wrong password with 401', async () => {
    process.env.SYS_ADMIN_EMAIL = 'admin@bookmate.tw';
    process.env.SYS_ADMIN_PASSWORD = 'AdminStrongPassword2026!';

    // Wrong password -> 401
    const badAdminRes = await postLogin(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'admin@bookmate.tw',
          password: 'WrongAdminPassword999',
        }),
      }),
    );
    expect(badAdminRes.status).toBe(401);
    expect(badAdminRes.headers.get('set-cookie')).toBeNull();

    // Correct credentials -> 200 with role='SYS_ADMIN' & HttpOnly Cookie
    const adminLoginRes = await postLogin(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'ADMIN@bookmate.tw',
          password: 'AdminStrongPassword2026!',
        }),
      }),
    );
    expect(adminLoginRes.status).toBe(200);
    const setCookie = adminLoginRes.headers.get('set-cookie');
    expect(setCookie).toContain('bookmate_access_token=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toMatch(/SameSite=Lax/i);

    const adminCookie = extractCookiePair(setCookie);
    expect(adminCookie).not.toBeNull();

    const adminLoginJson = (await adminLoginRes.json()) as {
      ok: boolean;
      data: { role: string; email: string };
    };
    expect(adminLoginJson.ok).toBe(true);
    expect(adminLoginJson.data.role).toBe('SYS_ADMIN');
    expect(adminLoginJson.data.email).toBe('admin@bookmate.tw');

    // GET /api/admin/tenants succeeds with SYS_ADMIN cookie
    const listTenantsRes = await getAdminTenants(
      new Request('http://localhost/api/admin/tenants', {
        headers: { Cookie: adminCookie! },
      }),
    );
    expect(listTenantsRes.status).toBe(200);
    const listTenantsJson = (await listTenantsRes.json()) as {
      ok: boolean;
      data: { tenants: Array<{ id: string }>; total: number };
    };
    expect(listTenantsJson.ok).toBe(true);
    expect(listTenantsJson.data.total).toBeGreaterThanOrEqual(1);
    expect(
      listTenantsJson.data.tenants.some((t) => t.id === DEMO_TENANT_ID),
    ).toBe(true);

    // PATCH /api/admin/tenants/[tenantId]/plan succeeds with SYS_ADMIN cookie
    const patchPlanRes = await patchAdminTenantPlan(
      new Request(
        `http://localhost/api/admin/tenants/${DEMO_TENANT_ID}/plan`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Cookie: adminCookie!,
          },
          body: JSON.stringify({
            plan: 'PRO',
            status: 'ACTIVE',
            customQuotaLimit: 6000,
          }),
        },
      ),
      { params: Promise.resolve({ tenantId: DEMO_TENANT_ID }) },
    );
    expect(patchPlanRes.status).toBe(200);
    const patchPlanJson = (await patchPlanRes.json()) as {
      ok: boolean;
      data: { plan: string; status: string; maxStaffSlots: number };
    };
    expect(patchPlanJson.ok).toBe(true);
    expect(patchPlanJson.data.plan).toBe('PRO');
    expect(patchPlanJson.data.status).toBe('ACTIVE');
    expect(patchPlanJson.data.maxStaffSlots).toBe(3);
  });

  it('returns 401 on wrong password and strictly rejects unauthenticated /api/merchant/* requests', async () => {
    const badLoginRes = await postLogin(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'demo@bookmate.tw',
          password: 'WrongPassword99',
        }),
      }),
    );
    expect(badLoginRes.status).toBe(401);
    expect(badLoginRes.headers.get('set-cookie')).toBeNull();

    const noCookieMetrics = await getDashboardMetrics(
      new Request('http://localhost/api/merchant/dashboard/metrics'),
    );
    expect(noCookieMetrics.status).toBe(401);

    const noCookieTenant = await getMerchantTenant(
      new Request('http://localhost/api/merchant/tenant'),
    );
    expect(noCookieTenant.status).toBe(401);

    const noCookieServices = await getMerchantServices(
      new Request('http://localhost/api/merchant/services'),
    );
    expect(noCookieServices.status).toBe(401);
  });

  it('clears bookmate_access_token cookie on POST /api/auth/logout', async () => {
    const logoutRes = await postLogout();
    expect(logoutRes.status).toBe(200);
    const setCookie = logoutRes.headers.get('set-cookie');
    expect(setCookie).toContain('bookmate_access_token=');
    expect(setCookie).toContain('Max-Age=0');
  });

  it('handles native Google OAuth 2.0 start (PKCE S256 + state cookie) and rejects CSRF state mismatch on callback', async () => {
    // 1. Missing GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET -> 302 to /login?oauth_error=not_configured
    const unconfiguredRes = await getGoogleOAuthStart(
      new Request('http://localhost/api/auth/google'),
    );
    expect(unconfiguredRes.status).toBe(302);
    expect(unconfiguredRes.headers.get('location')).toContain(
      '/login?oauth_error=not_configured',
    );

    // 2. Configured -> 302 to accounts.google.com with PKCE S256, state, and HttpOnly bookmate_oauth_state cookie
    process.env.GOOGLE_CLIENT_ID = 'test-google-client-id.apps.googleusercontent.com';
    process.env.GOOGLE_CLIENT_SECRET = 'test-google-client-secret-value';

    const startRes = await getGoogleOAuthStart(
      new Request('http://localhost/api/auth/google'),
    );
    expect(startRes.status).toBe(302);
    const location = startRes.headers.get('location') ?? '';
    const authUrl = new URL(location);
    expect(authUrl.origin).toBe('https://accounts.google.com');
    expect(authUrl.searchParams.get('response_type')).toBe('code');
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authUrl.searchParams.get('code_challenge')).toBeTruthy();
    const issuedState = authUrl.searchParams.get('state');
    expect(issuedState).toBeTruthy();

    const setOAuthCookie = startRes.headers.get('set-cookie') ?? '';
    expect(setOAuthCookie).toContain('bookmate_oauth_state=');
    expect(setOAuthCookie).toContain('HttpOnly');
    expect(setOAuthCookie).toMatch(/SameSite=Lax/i);

    const stateCookieMatch = /bookmate_oauth_state=([^;]+)/.exec(setOAuthCookie);
    expect(stateCookieMatch?.[1]).toBeTruthy();

    // 3. Callback with mismatched CSRF state -> rejects, clears cookie, redirects to /login?oauth_error=failed
    const csrfRes = await getGoogleOAuthCallback(
      new Request(
        'http://localhost/api/auth/google/callback?code=fake-code&state=attacker-tampered-state',
        {
          headers: {
            Cookie: `bookmate_oauth_state=${stateCookieMatch![1]}`,
          },
        },
      ),
    );
    expect(csrfRes.status).toBe(302);
    expect(csrfRes.headers.get('location')).toContain(
      '/login?oauth_error=failed',
    );
    const clearedCookie = csrfRes.headers.get('set-cookie') ?? '';
    expect(clearedCookie).toContain('bookmate_oauth_state=');
    expect(clearedCookie).toContain('Max-Age=0');
  });
});
