import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_TENANT_ID, resetMemoryRepository } from '@/lib/db';
import { resetAuthRevocationState } from '@/lib/security/auth';
import { POST as postLogin } from '@/app/api/auth/login/route';
import { POST as postLogout } from '@/app/api/auth/logout/route';
import { GET as getDashboardMetrics } from '@/app/api/merchant/dashboard/metrics/route';
import { GET as getMerchantTenant } from '@/app/api/merchant/tenant/route';
import { GET as getMerchantServices } from '@/app/api/merchant/services/route';

function extractCookiePair(setCookieHeader: string | null): string | null {
  if (!setCookieHeader) {
    return null;
  }
  const match = /bookmate_access_token=([^;]+)/.exec(setCookieHeader);
  return match ? `bookmate_access_token=${match[1]}` : null;
}

describe('Local Memory-Mode Auth Session Regression (/api/auth/* -> /api/merchant/*)', () => {
  beforeEach(() => {
    process.env.STORAGE_MODE = 'memory';
    delete process.env.AUTH_JWT_SECRET;
    resetAuthRevocationState();
    resetMemoryRepository({ seedDemoData: true });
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
});
