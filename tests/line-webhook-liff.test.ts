import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEMO_TENANT_ID,
  resetMemoryRepository,
  type BookMateRepository,
} from '@/lib/db';
import { encryptField } from '@/lib/security/crypto';
import { computeLineSignature } from '@/lib/line/signature';
import { createBookingAtomic } from '@/lib/booking/booking-service';
import {
  formatLocalBillingMonth,
  zonedTimeToUtcMs,
} from '@/lib/booking/slot-engine';
import { POST as postWebhook } from '@/app/api/webhook/[tenantId]/route';
import { POST as postLiffBooking } from '@/app/api/liff/[tenantId]/bookings/route';
import { GET as getLiffMyBookings } from '@/app/api/liff/[tenantId]/bookings/me/route';

const TEST_CHANNEL_ID = '2001234567';
const TEST_CHANNEL_SECRET = 'test_line_channel_secret_abcdef1234567890';
const TEST_CHANNEL_ACCESS_TOKEN =
  'test_line_channel_access_token_xyz9876543210abcd';
const LINE_USER_A = 'U11111111111111111111111111111111';
const LINE_USER_B = 'U22222222222222222222222222222222';

async function configureDemoLine(repo: BookMateRepository): Promise<void> {
  const nowIso = new Date().toISOString();
  await repo.upsertLineConfig({
    id: crypto.randomUUID(),
    tenantId: DEMO_TENANT_ID,
    channelId: TEST_CHANNEL_ID,
    liffId: '2001234567-AbCdEfGh',
    channelSecretEncrypted: encryptField(
      TEST_CHANNEL_SECRET,
      `${DEMO_TENANT_ID}:channel_secret`,
    ),
    channelAccessTokenEncrypted: encryptField(
      TEST_CHANNEL_ACCESS_TOKEN,
      `${DEMO_TENANT_ID}:channel_access_token`,
    ),
    tokenMasked: '****abcd',
    botUserId: 'Ubot00000000000000000000000000000',
    botDisplayName: 'Demo Salon Bot',
    webhookVerifiedAt: null,
    isActive: true,
    createdAt: nowIso,
    updatedAt: nowIso,
  });
}

function getNextBusinessWeekdayYmd(): string {
  // Demo salon is closed on Monday (dayOfWeek=1); pick a future Wednesday
  const d = new Date(Date.now() + 3 * 86_400_000);
  while (d.getUTCDay() !== 3) {
    d.setUTCDate(d.getUTCDate() + 1);
  }
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

describe('SEC-03 & SEC-04: LINE Webhook Signature/Replay/Postback & LIFF OIDC Verification', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    process.env.STORAGE_MODE = 'memory';
    delete process.env.GEMINI_API_KEY;
    const repo = resetMemoryRepository({ seedDemoData: true });
    await configureDemoLine(repo);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe('SEC-03: /api/webhook/[tenantId] Signature, Anti-Replay, Idempotency & Verify', () => {
    it('rejects missing signature, wrong signature, and 1-char tampered body with 401', async () => {
      const payload = JSON.stringify({ events: [] });

      // 1. Missing X-Line-Signature
      const missingRes = await postWebhook(
        new Request(`http://localhost/api/webhook/${DEMO_TENANT_ID}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
        }),
        { params: Promise.resolve({ tenantId: DEMO_TENANT_ID }) },
      );
      expect(missingRes.status).toBe(401);

      // 2. Wrong X-Line-Signature
      const wrongRes = await postWebhook(
        new Request(`http://localhost/api/webhook/${DEMO_TENANT_ID}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Line-Signature': 'InvalidBase64Signature==',
          },
          body: payload,
        }),
        { params: Promise.resolve({ tenantId: DEMO_TENANT_ID }) },
      );
      expect(wrongRes.status).toBe(401);

      // 3. Valid signature computed for originalBody, then 1 character tampered in body
      const originalBody = JSON.stringify({
        events: [
          {
            type: 'message',
            webhookEventId: 'evt-tamper-1',
            timestamp: Date.now(),
            replyToken: 'reply-token-1',
            source: { type: 'user', userId: LINE_USER_A },
            message: { id: 'msg-1', type: 'text', text: '請問明天有空嗎' },
          },
        ],
      });
      const sigForOriginal = computeLineSignature(
        originalBody,
        TEST_CHANNEL_SECRET,
      );
      const tamperedBody = originalBody.replace('明天有空嗎', '後天有空嗎');

      const tamperedRes = await postWebhook(
        new Request(`http://localhost/api/webhook/${DEMO_TENANT_ID}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Line-Signature': sigForOriginal,
          },
          body: tamperedBody,
        }),
        { params: Promise.resolve({ tenantId: DEMO_TENANT_ID }) },
      );
      expect(tamperedRes.status).toBe(401);
    });

    it('returns 200 and updates webhookVerifiedAt on LINE Console Verify (empty events)', async () => {
      const repo = resetMemoryRepository({ seedDemoData: true });
      await configureDemoLine(repo);

      const beforeConfig = await repo.getLineConfig(DEMO_TENANT_ID);
      expect(beforeConfig?.webhookVerifiedAt).toBeNull();

      const rawBody = JSON.stringify({ destination: 'Ubot', events: [] });
      const sig = computeLineSignature(rawBody, TEST_CHANNEL_SECRET);

      const res = await postWebhook(
        new Request(`http://localhost/api/webhook/${DEMO_TENANT_ID}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Line-Signature': sig,
          },
          body: rawBody,
        }),
        { params: Promise.resolve({ tenantId: DEMO_TENANT_ID }) },
      );
      expect(res.status).toBe(200);

      const afterConfig = await repo.getLineConfig(DEMO_TENANT_ID);
      expect(afterConfig?.webhookVerifiedAt).not.toBeNull();
    });

    it('ignores stale events (> 5 minutes old) and deduplicates repeated webhookEventId without double-charging quota', async () => {
      const repo = resetMemoryRepository({ seedDemoData: true });
      await configureDemoLine(repo);

      const replyCalls: unknown[] = [];
      globalThis.fetch = vi.fn(async (_url, init) => {
        if (init?.body) {
          replyCalls.push(JSON.parse(String(init.body)));
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }) as typeof fetch;

      // 1. Stale event (> 5 minutes old)
      const staleTimestamp = Date.now() - 6 * 60_000;
      const staleBody = JSON.stringify({
        events: [
          {
            type: 'message',
            webhookEventId: 'evt-stale-001',
            timestamp: staleTimestamp,
            replyToken: 'reply-stale',
            source: { type: 'user', userId: LINE_USER_A },
            message: { id: 'm-stale', type: 'text', text: '請問價目表' },
          },
        ],
      });
      const staleRes = await postWebhook(
        new Request(`http://localhost/api/webhook/${DEMO_TENANT_ID}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Line-Signature': computeLineSignature(
              staleBody,
              TEST_CHANNEL_SECRET,
            ),
          },
          body: staleBody,
        }),
        { params: Promise.resolve({ tenantId: DEMO_TENANT_ID }) },
      );
      expect(staleRes.status).toBe(200);
      const staleJson = (await staleRes.json()) as {
        data: { ignored: number; processed: number };
      };
      expect(staleJson.data.ignored).toBe(1);
      expect(staleJson.data.processed).toBe(0);
      expect(replyCalls.length).toBe(0);

      // 2. Fresh event sent twice with identical webhookEventId -> processed once, deduplicated once
      const freshBody = JSON.stringify({
        events: [
          {
            type: 'message',
            webhookEventId: 'evt-dup-001',
            timestamp: Date.now(),
            replyToken: 'reply-fresh-1',
            source: { type: 'user', userId: LINE_USER_A },
            message: { id: 'm-fresh', type: 'text', text: '請問單色凝膠多少錢' },
          },
        ],
      });
      const freshSig = computeLineSignature(freshBody, TEST_CHANNEL_SECRET);

      const firstRes = await postWebhook(
        new Request(`http://localhost/api/webhook/${DEMO_TENANT_ID}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Line-Signature': freshSig,
          },
          body: freshBody,
        }),
        { params: Promise.resolve({ tenantId: DEMO_TENANT_ID }) },
      );
      expect(firstRes.status).toBe(200);
      const firstJson = (await firstRes.json()) as {
        data: { processed: number; deduplicated: number };
      };
      expect(firstJson.data.processed).toBe(1);
      expect(firstJson.data.deduplicated).toBe(0);

      const billingMonth = formatLocalBillingMonth(new Date(), 'Asia/Taipei');
      const quotaAfterFirst = await repo.getAiQuota(
        DEMO_TENANT_ID,
        billingMonth,
        1500,
      );
      expect(quotaAfterFirst.usedCount).toBe(1);

      const secondRes = await postWebhook(
        new Request(`http://localhost/api/webhook/${DEMO_TENANT_ID}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Line-Signature': freshSig,
          },
          body: freshBody,
        }),
        { params: Promise.resolve({ tenantId: DEMO_TENANT_ID }) },
      );
      expect(secondRes.status).toBe(200);
      const secondJson = (await secondRes.json()) as {
        data: { processed: number; deduplicated: number };
      };
      expect(secondJson.data.processed).toBe(0);
      expect(secondJson.data.deduplicated).toBe(1);

      const quotaAfterSecond = await repo.getAiQuota(
        DEMO_TENANT_ID,
        billingMonth,
        1500,
      );
      expect(quotaAfterSecond.usedCount).toBe(1);
    });

    it('handles anti-no-show Postback two-step confirmation, idempotent confirm_booking, and confirm_cancel slot release', async () => {
      const repo = resetMemoryRepository({ seedDemoData: true });
      await configureDemoLine(repo);

      const sentPayloads: Array<{ messages: Array<Record<string, unknown>> }> =
        [];
      globalThis.fetch = vi.fn(async (_url, init) => {
        if (init?.body) {
          sentPayloads.push(
            JSON.parse(String(init.body)) as {
              messages: Array<Record<string, unknown>>;
            },
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }) as typeof fetch;

      // Create customer and PENDING booking
      const nowIso = new Date().toISOString();
      const customer = await repo.upsertCustomer({
        id: crypto.randomUUID(),
        tenantId: DEMO_TENANT_ID,
        lineUserId: LINE_USER_A,
        displayName: '測試顧客A',
        phoneEncrypted: null,
        phoneMasked: '0912-***-678',
        notes: null,
        tags: [],
        humanTakeoverUntil: null,
        humanTakeoverReason: null,
        needsAttention: false,
        noShowCount: 0,
        lastMessagePreview: null,
        lastInteractionAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      });

      const services = await repo.listServices(DEMO_TENANT_ID);
      const mainService = services.find((s) => s.serviceType === 'MAIN')!;
      const targetDate = getNextBusinessWeekdayYmd();
      const slotStartIso = new Date(
        zonedTimeToUtcMs(targetDate, '14:00', 'Asia/Taipei'),
      ).toISOString();

      const { booking } = await createBookingAtomic({
        tenantId: DEMO_TENANT_ID,
        customerId: customer.id,
        serviceId: mainService.id,
        startAt: slotStartIso,
        source: 'LIFF',
        idempotencyKey: 'postback-test-booking-1',
        repo,
      });
      expect(booking.status).toBe('PENDING');

      const sendPostback = async (
        eventId: string,
        data: string,
        userId: string = LINE_USER_A,
      ) => {
        const body = JSON.stringify({
          events: [
            {
              type: 'postback',
              webhookEventId: eventId,
              timestamp: Date.now(),
              replyToken: `rt-${eventId}`,
              source: { type: 'user', userId },
              postback: { data },
            },
          ],
        });
        return postWebhook(
          new Request(`http://localhost/api/webhook/${DEMO_TENANT_ID}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Line-Signature': computeLineSignature(
                body,
                TEST_CHANNEL_SECRET,
              ),
            },
            body,
          }),
          { params: Promise.resolve({ tenantId: DEMO_TENANT_ID }) },
        );
      };

      // 1. request_change MUST NOT cancel booking; replies with Quick Reply
      const changeRes = await sendPostback(
        'evt-pb-1',
        `action=request_change&bookingId=${booking.id}`,
      );
      expect(changeRes.status).toBe(200);
      const afterChange = await repo.getBookingById(DEMO_TENANT_ID, booking.id);
      expect(afterChange?.status).toBe('PENDING');
      const quickReplyMsg = sentPayloads[0]?.messages[0];
      expect(quickReplyMsg).toHaveProperty('quickReply');

      // 2. Another LINE user attempting postback IDOR is blocked
      const idorRes = await sendPostback(
        'evt-pb-idor',
        `action=confirm_cancel&bookingId=${booking.id}`,
        LINE_USER_B,
      );
      expect(idorRes.status).toBe(200);
      const afterIdor = await repo.getBookingById(DEMO_TENANT_ID, booking.id);
      expect(afterIdor?.status).toBe('PENDING');

      // 3. confirm_booking updates to CONFIRMED and is idempotent when clicked again
      const confirmRes1 = await sendPostback(
        'evt-pb-2',
        `action=confirm_booking&bookingId=${booking.id}`,
      );
      expect(confirmRes1.status).toBe(200);
      const confirmed1 = await repo.getBookingById(DEMO_TENANT_ID, booking.id);
      expect(confirmed1?.status).toBe('CONFIRMED');
      expect(confirmed1?.confirmedAt).not.toBeNull();

      const confirmRes2 = await sendPostback(
        'evt-pb-3',
        `action=confirm_booking&bookingId=${booking.id}`,
      );
      expect(confirmRes2.status).toBe(200);
      const confirmed2 = await repo.getBookingById(DEMO_TENANT_ID, booking.id);
      expect(confirmed2?.status).toBe('CONFIRMED');

      // 4. confirm_cancel cancels booking and releases the time slot
      const cancelRes = await sendPostback(
        'evt-pb-4',
        `action=confirm_cancel&bookingId=${booking.id}`,
      );
      expect(cancelRes.status).toBe(200);
      const cancelled = await repo.getBookingById(DEMO_TENANT_ID, booking.id);
      expect(cancelled?.status).toBe('CANCELLED');

      // Slot is now free and can be booked again immediately
      const rebooked = await createBookingAtomic({
        tenantId: DEMO_TENANT_ID,
        customerId: customer.id,
        serviceId: mainService.id,
        startAt: slotStartIso,
        source: 'LIFF',
        idempotencyKey: 'postback-rebook-after-cancel',
        repo,
      });
      expect(rebooked.booking.status).toBe('PENDING');
    });
  });

  describe('SEC-04: LIFF idToken OIDC Verification & Anti-Spoofing', () => {
    it('rejects missing Authorization or forged idToken with 401 on /bookings and /bookings/me', async () => {
      const services = await resetMemoryRepository({
        seedDemoData: true,
      }).listServices(DEMO_TENANT_ID);
      const repo = resetMemoryRepository({ seedDemoData: true });
      await configureDemoLine(repo);
      const mainService = services.find((s) => s.serviceType === 'MAIN')!;
      const startAt = new Date(
        zonedTimeToUtcMs(
          getNextBusinessWeekdayYmd(),
          '15:00',
          'Asia/Taipei',
        ),
      ).toISOString();

      // Missing Authorization on POST /bookings
      const noAuthBookingRes = await postLiffBooking(
        new Request(
          `http://localhost/api/liff/${DEMO_TENANT_ID}/bookings`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              serviceId: mainService.id,
              startAt,
              displayName: '小美',
              phone: '0912345678',
              idempotencyKey: 'no-auth-1',
            }),
          },
        ),
        { params: Promise.resolve({ tenantId: DEMO_TENANT_ID }) },
      );
      expect(noAuthBookingRes.status).toBe(401);

      // Missing Authorization on GET /bookings/me
      const noAuthMeRes = await getLiffMyBookings(
        new Request(
          `http://localhost/api/liff/${DEMO_TENANT_ID}/bookings/me`,
        ),
        { params: Promise.resolve({ tenantId: DEMO_TENANT_ID }) },
      );
      expect(noAuthMeRes.status).toBe(401);

      // Forged idToken rejected by LINE Verify API -> 401
      globalThis.fetch = vi.fn(async () => {
        return new Response(
          JSON.stringify({ error: 'invalid_request', error_description: 'Invalid IdToken' }),
          { status: 400 },
        );
      }) as typeof fetch;

      const forgedBookingRes = await postLiffBooking(
        new Request(
          `http://localhost/api/liff/${DEMO_TENANT_ID}/bookings`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer forged.id.token',
            },
            body: JSON.stringify({
              serviceId: mainService.id,
              startAt,
              displayName: '偽造者',
              phone: '0912345678',
              idempotencyKey: 'forged-1',
            }),
          },
        ),
        { params: Promise.resolve({ tenantId: DEMO_TENANT_ID }) },
      );
      expect(forgedBookingRes.status).toBe(401);

      const forgedMeRes = await getLiffMyBookings(
        new Request(
          `http://localhost/api/liff/${DEMO_TENANT_ID}/bookings/me`,
          {
            headers: { Authorization: 'Bearer forged.id.token' },
          },
        ),
        { params: Promise.resolve({ tenantId: DEMO_TENANT_ID }) },
      );
      expect(forgedMeRes.status).toBe(401);
    });

    it('completely ignores spoofed lineUserId in request body and binds booking strictly to verified LINE sub', async () => {
      const repo = resetMemoryRepository({ seedDemoData: true });
      await configureDemoLine(repo);
      const services = await repo.listServices(DEMO_TENANT_ID);
      const mainService = services.find((s) => s.serviceType === 'MAIN')!;
      const startAt = new Date(
        zonedTimeToUtcMs(
          getNextBusinessWeekdayYmd(),
          '16:00',
          'Asia/Taipei',
        ),
      ).toISOString();

      // Mock LINE OIDC Verify to return verified sub = LINE_USER_A
      globalThis.fetch = vi.fn(async () => {
        return new Response(
          JSON.stringify({
            iss: 'https://access.line.me',
            sub: LINE_USER_A,
            aud: TEST_CHANNEL_ID,
            exp: Math.floor(Date.now() / 1000) + 3600,
            name: '真實使用者A',
          }),
          { status: 200 },
        );
      }) as typeof fetch;

      // Attacker injects spoofed lineUserId = LINE_USER_B into JSON body
      const createRes = await postLiffBooking(
        new Request(
          `http://localhost/api/liff/${DEMO_TENANT_ID}/bookings`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer valid-liff-id-token-user-a',
            },
            body: JSON.stringify({
              serviceId: mainService.id,
              startAt,
              displayName: '真實使用者A',
              phone: '0912-345-678',
              lineUserId: LINE_USER_B, // SPOOFED! Must be ignored
              idempotencyKey: 'spoof-body-test-1',
            }),
          },
        ),
        { params: Promise.resolve({ tenantId: DEMO_TENANT_ID }) },
      );
      expect(createRes.status).toBe(201);
      const createJson = (await createRes.json()) as {
        data: { bookingId: string };
      };

      // Verify DB: customer for LINE_USER_B was NOT created; booking belongs to LINE_USER_A
      const spoofedCustomer = await repo.getCustomerByLineUserId(
        DEMO_TENANT_ID,
        LINE_USER_B,
      );
      expect(spoofedCustomer).toBeNull();

      const verifiedCustomer = await repo.getCustomerByLineUserId(
        DEMO_TENANT_ID,
        LINE_USER_A,
      );
      expect(verifiedCustomer).not.toBeNull();

      const savedBooking = await repo.getBookingById(
        DEMO_TENANT_ID,
        createJson.data.bookingId,
      );
      expect(savedBooking?.customerId).toBe(verifiedCustomer?.id);

      // GET /bookings/me with LINE_USER_A token returns the booking
      const meRes = await getLiffMyBookings(
        new Request(
          `http://localhost/api/liff/${DEMO_TENANT_ID}/bookings/me?scope=upcoming`,
          {
            headers: { Authorization: 'Bearer valid-liff-id-token-user-a' },
          },
        ),
        { params: Promise.resolve({ tenantId: DEMO_TENANT_ID }) },
      );
      expect(meRes.status).toBe(200);
      const meJson = (await meRes.json()) as {
        data: { bookings: Array<{ id: string }> };
      };
      expect(meJson.data.bookings.some((b) => b.id === createJson.data.bookingId)).toBe(true);
    });
  });
});
