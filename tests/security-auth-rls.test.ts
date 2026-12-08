import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEMO_OWNER_USER_ID,
  DEMO_TENANT_ID,
  resetMemoryRepository,
  type BookingRecord,
  type CustomerRecord,
  type ServiceRecord,
  type TenantRecord,
} from '@/lib/db';
import {
  detectRefreshTokenReplay,
  isUserSessionRevoked,
  resetAuthRevocationState,
  revokeRefreshToken,
  signMemoryJwt,
} from '@/lib/security/auth';
import { GET as getMerchantTenant } from '@/app/api/merchant/tenant/route';
import { GET as getMerchantServices } from '@/app/api/merchant/services/route';
import {
  DELETE as deleteMerchantService,
  PATCH as patchMerchantService,
} from '@/app/api/merchant/services/[serviceId]/route';
import { GET as getMerchantBookings } from '@/app/api/merchant/bookings/route';
import {
  GET as getMerchantBookingDetail,
  PATCH as patchMerchantBooking,
} from '@/app/api/merchant/bookings/[bookingId]/route';
import { GET as getMerchantCustomers } from '@/app/api/merchant/customers/route';
import { POST as postCustomerTakeover } from '@/app/api/merchant/customers/[customerId]/takeover/route';
import { GET as getAdminTenants } from '@/app/api/admin/tenants/route';

const TENANT_B_ID = '00000000-0000-4000-8000-000000000002';
const OWNER_B_USER_ID = '00000000-0000-4000-8000-000000000098';
const ADMIN_USER_ID = '00000000-0000-4000-8000-000000000000';

function makeAuthReq(
  url: string,
  token?: string,
  init?: RequestInit,
): Request {
  const headers = new Headers(init?.headers);
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return new Request(url, { ...init, headers });
}

describe('SEC-01 & SEC-02: Auth, RTR Replay Detection, Multi-Tenant IDOR & Schema RLS', () => {
  beforeEach(() => {
    process.env.STORAGE_MODE = 'memory';
    process.env.AUTH_JWT_SECRET = 'qa-test-jwt-secret-key-at-least-32-chars!!';
    resetAuthRevocationState();
    resetMemoryRepository({ seedDemoData: true });
  });

  describe('SEC-01: JWT Authentication & Claim Integrity', () => {
    it('rejects requests without Authorization token on /api/merchant/* and /api/admin/*', async () => {
      const merchantRes = await getMerchantTenant(
        makeAuthReq('http://localhost/api/merchant/tenant'),
      );
      expect(merchantRes.status).toBe(401);

      const servicesRes = await getMerchantServices(
        makeAuthReq('http://localhost/api/merchant/services'),
      );
      expect(servicesRes.status).toBe(401);

      const adminRes = await getAdminTenants(
        makeAuthReq('http://localhost/api/admin/tenants'),
      );
      expect(adminRes.status).toBe(401);
    });

    it('rejects expired JWT on /api/merchant/* and /api/admin/*', async () => {
      const expiredMerchantJwt = signMemoryJwt({
        sub: DEMO_OWNER_USER_ID,
        app_metadata: { tenant_id: DEMO_TENANT_ID, role: 'MERCHANT_OWNER' },
        exp: Math.floor(Date.now() / 1000) - 60,
      });

      const merchantRes = await getMerchantTenant(
        makeAuthReq('http://localhost/api/merchant/tenant', expiredMerchantJwt),
      );
      expect(merchantRes.status).toBe(401);

      const expiredAdminJwt = signMemoryJwt({
        sub: ADMIN_USER_ID,
        app_metadata: { role: 'SYS_ADMIN' },
        exp: Math.floor(Date.now() / 1000) - 10,
      });

      const adminRes = await getAdminTenants(
        makeAuthReq('http://localhost/api/admin/tenants', expiredAdminJwt),
      );
      expect(adminRes.status).toBe(401);
    });

    it('rejects tampered-signature JWT on /api/merchant/* and /api/admin/*', async () => {
      const validJwt = signMemoryJwt({
        sub: DEMO_OWNER_USER_ID,
        app_metadata: { tenant_id: DEMO_TENANT_ID, role: 'MERCHANT_OWNER' },
      });
      const [h, p, s] = validJwt.split('.');
      const tamperedSig =
        (s?.slice(0, -1) ?? '') + (s?.endsWith('A') ? 'B' : 'A');
      const tamperedJwt = `${h}.${p}.${tamperedSig}`;

      const merchantRes = await getMerchantTenant(
        makeAuthReq('http://localhost/api/merchant/tenant', tamperedJwt),
      );
      expect(merchantRes.status).toBe(401);

      const wrongSecretAdminJwt = signMemoryJwt(
        {
          sub: ADMIN_USER_ID,
          app_metadata: { role: 'SYS_ADMIN' },
        },
        'attacker-forged-secret-key-000000000000',
      );
      const adminRes = await getAdminTenants(
        makeAuthReq('http://localhost/api/admin/tenants', wrongSecretAdminJwt),
      );
      expect(adminRes.status).toBe(401);
    });

    it('completely ignores spoofed user_metadata.tenant_id and user_metadata.role', async () => {
      // Attacker only puts tenant_id & role inside user_metadata, omitting app_metadata
      const spoofedOnlyUserMetaJwt = signMemoryJwt({
        sub: 'attacker-user-1',
        user_metadata: {
          tenant_id: DEMO_TENANT_ID,
          role: 'MERCHANT_OWNER',
        },
      });

      const merchantRes = await getMerchantTenant(
        makeAuthReq(
          'http://localhost/api/merchant/tenant',
          spoofedOnlyUserMetaJwt,
        ),
      );
      expect([401, 403]).toContain(merchantRes.status);

      const spoofedAdminUserMetaJwt = signMemoryJwt({
        sub: 'attacker-user-2',
        user_metadata: {
          role: 'SYS_ADMIN',
        },
      });
      const adminRes = await getAdminTenants(
        makeAuthReq(
          'http://localhost/api/admin/tenants',
          spoofedAdminUserMetaJwt,
        ),
      );
      expect([401, 403]).toContain(adminRes.status);

      // Even when MERCHANT_OWNER has valid app_metadata, spoofing user_metadata.tenant_id to Tenant B
      // MUST NOT allow switching tenant context (still resolves to DEMO_TENANT_ID only).
      const validMerchantWithSpoofedUserMeta = signMemoryJwt({
        sub: DEMO_OWNER_USER_ID,
        app_metadata: { tenant_id: DEMO_TENANT_ID, role: 'MERCHANT_OWNER' },
        user_metadata: { tenant_id: TENANT_B_ID, role: 'SYS_ADMIN' },
      });

      const tenantRes = await getMerchantTenant(
        makeAuthReq(
          'http://localhost/api/merchant/tenant',
          validMerchantWithSpoofedUserMeta,
        ),
      );
      expect(tenantRes.status).toBe(200);
      const tenantBody = (await tenantRes.json()) as {
        ok: boolean;
        data: { id: string };
      };
      expect(tenantBody.ok).toBe(true);
      expect(tenantBody.data.id).toBe(DEMO_TENANT_ID);

      // Merchant attempting to access /api/admin/tenants with spoofed user_metadata.role=SYS_ADMIN must get 403
      const escalatedAdminRes = await getAdminTenants(
        makeAuthReq(
          'http://localhost/api/admin/tenants',
          validMerchantWithSpoofedUserMeta,
        ),
      );
      expect(escalatedAdminRes.status).toBe(403);
    });

    it('detects Refresh Token replay and immediately revokes all active sessions for that user', async () => {
      const activeJwt = signMemoryJwt({
        sub: DEMO_OWNER_USER_ID,
        app_metadata: { tenant_id: DEMO_TENANT_ID, role: 'MERCHANT_OWNER' },
      });

      // Sanity check: active JWT works before replay
      const beforeRes = await getMerchantTenant(
        makeAuthReq('http://localhost/api/merchant/tenant', activeJwt),
      );
      expect(beforeRes.status).toBe(200);

      // Simulate RTR: refresh token rt-001 was already rotated/revoked
      revokeRefreshToken('rt-001', DEMO_OWNER_USER_ID);
      expect(isUserSessionRevoked(DEMO_OWNER_USER_ID)).toBe(false);

      // Replaying revoked rt-001 must throw 401 and revoke all sessions for DEMO_OWNER_USER_ID
      expect(() => detectRefreshTokenReplay('rt-001')).toThrowError(
        /Refresh Token/,
      );
      expect(isUserSessionRevoked(DEMO_OWNER_USER_ID)).toBe(true);

      // Previously valid JWT is now immediately rejected with 401
      const afterRes = await getMerchantTenant(
        makeAuthReq('http://localhost/api/merchant/tenant', activeJwt),
      );
      expect(afterRes.status).toBe(401);
    });
  });

  describe('SEC-02: Multi-Tenant Cross-Tenant Isolation (IDOR / BOLA)', () => {
    it('strictly blocks Tenant A from reading, modifying, or deleting Tenant B services, bookings, and customers', async () => {
      const repo = resetMemoryRepository({ seedDemoData: true });
      const nowIso = new Date().toISOString();

      // Seed Tenant B with its own service, customer, and booking
      const tenantB: TenantRecord = {
        id: TENANT_B_ID,
        ownerUserId: OWNER_B_USER_ID,
        name: '競爭對手美甲館 B',
        slug: 'rival-salon-b',
        timezone: 'Asia/Taipei',
        plan: 'PRO',
        status: 'ACTIVE',
        maxStaffSlots: 2,
        reminderEnabled: true,
        reminderHoursBefore: 24,
        paymentNotice: '現金支付',
        faqKnowledge: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      await repo.createTenant(tenantB);

      const serviceB: ServiceRecord = {
        id: crypto.randomUUID(),
        tenantId: TENANT_B_ID,
        serviceType: 'MAIN',
        name: 'B店專屬頂級凝膠',
        description: '機密定價服務',
        priceTwd: 2500,
        durationMinutes: 90,
        bufferMinutes: 0,
        requiresRemovalOption: true,
        sortOrder: 1,
        isActive: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      await repo.createService(serviceB);

      const customerB: CustomerRecord = {
        id: crypto.randomUUID(),
        tenantId: TENANT_B_ID,
        lineUserId: 'Ubbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        displayName: 'B店VIP顧客',
        phoneEncrypted: null,
        phoneMasked: '0988-***-888',
        notes: 'VIP機密備註',
        tags: ['VIP'],
        humanTakeoverUntil: null,
        humanTakeoverReason: null,
        needsAttention: false,
        noShowCount: 0,
        lastMessagePreview: null,
        lastInteractionAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      await repo.upsertCustomer(customerB);

      const bookingStart = new Date(Date.now() + 48 * 3_600_000).toISOString();
      const bookingEnd = new Date(
        Date.now() + 48 * 3_600_000 + 90 * 60_000,
      ).toISOString();
      const bookingB: BookingRecord = {
        id: crypto.randomUUID(),
        tenantId: TENANT_B_ID,
        customerId: customerB.id,
        serviceId: serviceB.id,
        addonServiceIds: [],
        addonSnapshots: [],
        staffSlotIndex: 1,
        startAt: bookingStart,
        endAt: bookingEnd,
        totalDurationMinutes: 90,
        status: 'PENDING',
        source: 'LIFF',
        serviceNameSnapshot: serviceB.name,
        priceTwdSnapshot: serviceB.priceTwd,
        customerNote: 'B店客人備註',
        merchantNote: 'B店內部備註',
        idempotencyKey: 'tenant-b-booking-1',
        confirmedAt: null,
        cancelledAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      await repo.insertBookingAtomic(bookingB);

      const tenantAJwt = signMemoryJwt({
        sub: DEMO_OWNER_USER_ID,
        app_metadata: { tenant_id: DEMO_TENANT_ID, role: 'MERCHANT_OWNER' },
      });

      // 1. Tenant A tries to PATCH / DELETE Tenant B's service -> 404
      const patchSvcRes = await patchMerchantService(
        makeAuthReq(
          `http://localhost/api/merchant/services/${serviceB.id}`,
          tenantAJwt,
          {
            method: 'PATCH',
            body: JSON.stringify({ name: '被竄改的服務', priceTwd: 1 }),
          },
        ),
        { params: Promise.resolve({ serviceId: serviceB.id }) },
      );
      expect([403, 404]).toContain(patchSvcRes.status);

      const deleteSvcRes = await deleteMerchantService(
        makeAuthReq(
          `http://localhost/api/merchant/services/${serviceB.id}`,
          tenantAJwt,
          { method: 'DELETE' },
        ),
        { params: Promise.resolve({ serviceId: serviceB.id }) },
      );
      expect([403, 404]).toContain(deleteSvcRes.status);

      // Verify Tenant B's service was untouched
      const untouchedServiceB = await repo.getServiceById(
        TENANT_B_ID,
        serviceB.id,
      );
      expect(untouchedServiceB?.name).toBe('B店專屬頂級凝膠');
      expect(untouchedServiceB?.priceTwd).toBe(2500);

      // 2. Tenant A tries to GET / PATCH Tenant B's booking -> 404
      const getBkRes = await getMerchantBookingDetail(
        makeAuthReq(
          `http://localhost/api/merchant/bookings/${bookingB.id}`,
          tenantAJwt,
        ),
        { params: Promise.resolve({ bookingId: bookingB.id }) },
      );
      expect([403, 404]).toContain(getBkRes.status);

      const patchBkRes = await patchMerchantBooking(
        makeAuthReq(
          `http://localhost/api/merchant/bookings/${bookingB.id}`,
          tenantAJwt,
          {
            method: 'PATCH',
            body: JSON.stringify({ status: 'CANCELLED' }),
          },
        ),
        { params: Promise.resolve({ bookingId: bookingB.id }) },
      );
      expect([403, 404]).toContain(patchBkRes.status);

      const untouchedBookingB = await repo.getBookingById(
        TENANT_B_ID,
        bookingB.id,
      );
      expect(untouchedBookingB?.status).toBe('PENDING');

      // 3. Tenant A tries to toggle takeover on Tenant B's customer -> 404
      const takeoverRes = await postCustomerTakeover(
        makeAuthReq(
          `http://localhost/api/merchant/customers/${customerB.id}/takeover`,
          tenantAJwt,
          {
            method: 'POST',
            body: JSON.stringify({ mode: 'ENABLE', durationHours: 24 }),
          },
        ),
        { params: Promise.resolve({ customerId: customerB.id }) },
      );
      expect([403, 404]).toContain(takeoverRes.status);

      // 4. Tenant A list endpoints return zero Tenant B records
      const listSvcRes = await getMerchantServices(
        makeAuthReq('http://localhost/api/merchant/services', tenantAJwt),
      );
      const listSvcJson = (await listSvcRes.json()) as {
        data: { services: Array<{ id: string; tenantId: string }> };
      };
      expect(listSvcJson.data.services.some((s) => s.id === serviceB.id)).toBe(
        false,
      );

      const listCustRes = await getMerchantCustomers(
        makeAuthReq('http://localhost/api/merchant/customers', tenantAJwt),
      );
      const listCustJson = (await listCustRes.json()) as {
        data: { customers: Array<{ id: string }> };
      };
      expect(
        listCustJson.data.customers.some((c) => c.id === customerB.id),
      ).toBe(false);

      const fromIso = new Date(Date.now() - 86_400_000).toISOString();
      const toIso = new Date(Date.now() + 7 * 86_400_000).toISOString();
      const listBkRes = await getMerchantBookings(
        makeAuthReq(
          `http://localhost/api/merchant/bookings?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}`,
          tenantAJwt,
        ),
      );
      const listBkJson = (await listBkRes.json()) as {
        data: { bookings: Array<{ id: string }> };
      };
      expect(listBkJson.data.bookings.some((b) => b.id === bookingB.id)).toBe(
        false,
      );
    });
  });

  describe('SEC-02 Static Verification: contracts/schema.sql RLS Enforcement', () => {
    it('verifies every CREATE TABLE in contracts/schema.sql has ENABLE and FORCE ROW LEVEL SECURITY', () => {
      const schemaPath = path.resolve(process.cwd(), 'contracts/schema.sql');
      const sql = fs.readFileSync(schemaPath, 'utf8');

      const tableRegex = /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([a-z0-9_]+)/gi;
      const tables: string[] = [];
      let match = tableRegex.exec(sql);
      while (match !== null) {
        if (match[1]) {
          tables.push(match[1].toLowerCase());
        }
        match = tableRegex.exec(sql);
      }

      expect(tables.length).toBeGreaterThanOrEqual(12);

      for (const table of tables) {
        const enablePattern = new RegExp(
          `ALTER\\s+TABLE\\s+${table}\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY\\s*;`,
          'i',
        );
        const forcePattern = new RegExp(
          `ALTER\\s+TABLE\\s+${table}\\s+FORCE\\s+ROW\\s+LEVEL\\s+SECURITY\\s*;`,
          'i',
        );
        expect(sql, `Missing ENABLE RLS on table ${table}`).toMatch(
          enablePattern,
        );
        expect(sql, `Missing FORCE RLS on table ${table}`).toMatch(
          forcePattern,
        );
      }

      // Ensure app_current_tenant_id() only reads app_metadata and never user_metadata
      const fnMatch =
        /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+app_current_tenant_id\(\)[\s\S]*?AS\s+\$\$[\s\S]*?\$\$;/i.exec(
          sql,
        );
      expect(fnMatch).not.toBeNull();
      expect(fnMatch?.[0]).toContain("'app_metadata'");
      expect(fnMatch?.[0]).not.toContain("'user_metadata'");
    });
  });
});
