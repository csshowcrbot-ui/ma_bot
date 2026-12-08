import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEMO_TENANT_ID,
  resetMemoryRepository,
  type BookMateRepository,
} from '@/lib/db';
import {
  computeAvailableSlots,
  zonedTimeToUtcMs,
} from '@/lib/booking/slot-engine';
import {
  createBookingAtomic,
  updateBookingStatus,
} from '@/lib/booking/booking-service';
import { encryptField } from '@/lib/security/crypto';
import { AppError } from '@/lib/http/response';
import { POST as postCronReminders } from '@/app/api/cron/reminders/route';

function getNextWeekdayYmd(targetDayOfWeek: number): string {
  // 0=Sun, 1=Mon, ..., 6=Sat
  const d = new Date(Date.now() + 3 * 86_400_000);
  while (d.getUTCDay() !== targetDayOfWeek) {
    d.setUTCDate(d.getUTCDate() + 1);
  }
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

async function createCustomer(
  repo: BookMateRepository,
  lineUserId: string,
  displayName: string,
) {
  const nowIso = new Date().toISOString();
  return repo.upsertCustomer({
    id: crypto.randomUUID(),
    tenantId: DEMO_TENANT_ID,
    lineUserId,
    displayName,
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
}

describe('Booking Concurrency, Slot Engine & Cron Reminders', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    process.env.STORAGE_MODE = 'memory';
    process.env.CRON_SECRET = 'qa-super-secret-cron-token-12345';
    resetMemoryRepository({ seedDemoData: true });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe('Slot Engine: Main + Add-on Duration/Price, Closed Days, Blocked Slots & Existing Bookings', () => {
    it('computes dynamic duration/price for main + add-on and excludes closed day, blocked_slots, and active bookings', async () => {
      const repo = resetMemoryRepository({ seedDemoData: true });
      const services = await repo.listServices(DEMO_TENANT_ID);
      const mainService = services.find((s) => s.serviceType === 'MAIN')!;
      const addonService = services.find((s) => s.serviceType === 'ADDON')!;
      expect(mainService).toBeDefined();
      expect(addonService).toBeDefined();

      // 1. Explicitly set Monday (dayOfWeek = 1) as closed and verify closed-day exclusion
      const existingHours = await repo.getBusinessHours(DEMO_TENANT_ID);
      await repo.replaceBusinessHours(
        DEMO_TENANT_ID,
        existingHours.map((h) =>
          h.dayOfWeek === 1 ? { ...h, isClosed: true } : h,
        ),
      );
      const nextMonday = getNextWeekdayYmd(1);
      const closedAvail = await computeAvailableSlots({
        tenantId: DEMO_TENANT_ID,
        date: nextMonday,
        serviceId: mainService.id,
        repo,
      });
      expect(closedAvail.slots.length).toBe(0);
      expect(closedAvail.nextAvailableDate).not.toBeNull();

      // 2. Open day (Thursday = 4) with Main + Add-on dynamically sums duration & price
      const nextThursday = getNextWeekdayYmd(4);
      const withAddonAvail = await computeAvailableSlots({
        tenantId: DEMO_TENANT_ID,
        date: nextThursday,
        serviceId: mainService.id,
        addonServiceIds: [addonService.id],
        repo,
      });
      expect(withAddonAvail.totalDurationMinutes).toBe(
        mainService.durationMinutes + addonService.durationMinutes,
      );
      expect(withAddonAvail.totalPriceTwd).toBe(
        mainService.priceTwd + addonService.priceTwd,
      );
      expect(withAddonAvail.slots.length).toBeGreaterThan(0);

      // Verify 14:00 is currently available
      expect(
        withAddonAvail.slots.some((s) => s.localLabel === '14:00'),
      ).toBe(true);

      // 3. Block 14:00–15:30 -> 14:00 slot must be excluded
      await repo.createBlockedSlot({
        id: crypto.randomUUID(),
        tenantId: DEMO_TENANT_ID,
        staffSlotIndex: null,
        startAt: new Date(
          zonedTimeToUtcMs(nextThursday, '14:00', 'Asia/Taipei'),
        ).toISOString(),
        endAt: new Date(
          zonedTimeToUtcMs(nextThursday, '15:30', 'Asia/Taipei'),
        ).toISOString(),
        reason: '臨時外出',
        createdAt: new Date().toISOString(),
      });

      const afterBlockAvail = await computeAvailableSlots({
        tenantId: DEMO_TENANT_ID,
        date: nextThursday,
        serviceId: mainService.id,
        addonServiceIds: [addonService.id],
        repo,
      });
      expect(
        afterBlockAvail.slots.some((s) => s.localLabel === '14:00'),
      ).toBe(false);

      // 4. Create an active booking at 11:00 -> 11:00 slot must be excluded
      const customer = await createCustomer(
        repo,
        'U44444444444444444444444444444444',
        '預約測試客',
      );
      const start11 = new Date(
        zonedTimeToUtcMs(nextThursday, '11:00', 'Asia/Taipei'),
      ).toISOString();
      await createBookingAtomic({
        tenantId: DEMO_TENANT_ID,
        customerId: customer.id,
        serviceId: mainService.id,
        startAt: start11,
        source: 'LIFF',
        idempotencyKey: 'slot-check-11am',
        repo,
      });

      const afterBookAvail = await computeAvailableSlots({
        tenantId: DEMO_TENANT_ID,
        date: nextThursday,
        serviceId: mainService.id,
        repo,
      });
      expect(
        afterBookAvail.slots.some((s) => s.localLabel === '11:00'),
      ).toBe(false);
    });
  });

  describe('Anti-Overbooking Concurrency, Idempotency & Cancellation Release', () => {
    it('allows only 1 booking on concurrent/overlapping attempts, returns 409 BOOKING_SLOT_CONFLICT for 2nd, handles idempotency, and releases on cancel', async () => {
      const repo = resetMemoryRepository({ seedDemoData: true });
      const services = await repo.listServices(DEMO_TENANT_ID);
      const mainService = services.find((s) => s.serviceType === 'MAIN')!;
      const customer1 = await createCustomer(
        repo,
        'U55555555555555555555555555555555',
        '搶約客A',
      );
      const customer2 = await createCustomer(
        repo,
        'U66666666666666666666666666666666',
        '搶約客B',
      );

      const targetDate = getNextWeekdayYmd(5); // Friday
      const slotStartIso = new Date(
        zonedTimeToUtcMs(targetDate, '13:00', 'Asia/Taipei'),
      ).toISOString();

      // Concurrent race on the exact same slot (tenant has maxStaffSlots = 1)
      const results = await Promise.allSettled([
        createBookingAtomic({
          tenantId: DEMO_TENANT_ID,
          customerId: customer1.id,
          serviceId: mainService.id,
          startAt: slotStartIso,
          source: 'LIFF',
          idempotencyKey: 'race-key-1',
          repo,
        }),
        createBookingAtomic({
          tenantId: DEMO_TENANT_ID,
          customerId: customer2.id,
          serviceId: mainService.id,
          startAt: slotStartIso,
          source: 'LIFF',
          idempotencyKey: 'race-key-2',
          repo,
        }),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(fulfilled.length).toBe(1);
      expect(rejected.length).toBe(1);

      const err = (rejected[0] as PromiseRejectedResult).reason as AppError;
      expect(err).toBeInstanceOf(AppError);
      expect(err.status).toBe(409);
      expect(err.code).toBe('BOOKING_SLOT_CONFLICT');

      const winningBooking = (
        fulfilled[0] as PromiseFulfilledResult<
          Awaited<ReturnType<typeof createBookingAtomic>>
        >
      ).value.booking;

      // Overlapping 30 minutes later also returns 409 BOOKING_SLOT_CONFLICT
      const overlapStartIso = new Date(
        zonedTimeToUtcMs(targetDate, '13:30', 'Asia/Taipei'),
      ).toISOString();
      await expect(
        createBookingAtomic({
          tenantId: DEMO_TENANT_ID,
          customerId: customer2.id,
          serviceId: mainService.id,
          startAt: overlapStartIso,
          source: 'LIFF',
          idempotencyKey: 'overlap-key-3',
          repo,
        }),
      ).rejects.toMatchObject({
        status: 409,
        code: 'BOOKING_SLOT_CONFLICT',
      });

      // Resending the same idempotencyKey returns the original booking idempotently
      const replayRes = await createBookingAtomic({
        tenantId: DEMO_TENANT_ID,
        customerId: winningBooking.customerId,
        serviceId: mainService.id,
        startAt: slotStartIso,
        source: 'LIFF',
        idempotencyKey: winningBooking.idempotencyKey!,
        repo,
      });
      expect(replayRes.deduplicated).toBe(true);
      expect(replayRes.booking.id).toBe(winningBooking.id);

      // Cancel booking -> slot immediately released
      await updateBookingStatus({
        tenantId: DEMO_TENANT_ID,
        bookingId: winningBooking.id,
        status: 'CANCELLED',
        repo,
      });

      const rebookRes = await createBookingAtomic({
        tenantId: DEMO_TENANT_ID,
        customerId: customer2.id,
        serviceId: mainService.id,
        startAt: slotStartIso,
        source: 'LIFF',
        idempotencyKey: 'after-cancel-rebook',
        repo,
      });
      expect(rebookRes.booking.status).toBe('PENDING');
      expect(rebookRes.booking.customerId).toBe(customer2.id);
    });
  });

  describe('/api/cron/reminders: Auth, Due PENDING Dispatch & SKIPPED Protection', () => {
    it('rejects invalid CRON_SECRET with 401', async () => {
      const noSecretRes = await postCronReminders(
        new Request('http://localhost/api/cron/reminders', { method: 'POST' }),
      );
      expect(noSecretRes.status).toBe(401);

      const wrongSecretRes = await postCronReminders(
        new Request('http://localhost/api/cron/reminders', {
          method: 'POST',
          headers: { Authorization: 'Bearer wrong-cron-secret' },
        }),
      );
      expect(wrongSecretRes.status).toBe(401);
    });

    it('sends due PENDING reminder and marks SENT, while marking CANCELLED and MANUAL: bookings SKIPPED without wasting Push', async () => {
      const repo = resetMemoryRepository({ seedDemoData: true });
      const nowIso = new Date().toISOString();

      await repo.upsertLineConfig({
        id: crypto.randomUUID(),
        tenantId: DEMO_TENANT_ID,
        channelId: '2001234567',
        liffId: null,
        channelSecretEncrypted: encryptField(
          'secret_12345678901234567890',
          `${DEMO_TENANT_ID}:channel_secret`,
        ),
        channelAccessTokenEncrypted: encryptField(
          'token_12345678901234567890',
          `${DEMO_TENANT_ID}:channel_access_token`,
        ),
        tokenMasked: '****7890',
        botUserId: 'Ubot1',
        botDisplayName: 'Demo Bot',
        webhookVerifiedAt: nowIso,
        isActive: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      });

      const services = await repo.listServices(DEMO_TENANT_ID);
      const mainService = services.find((s) => s.serviceType === 'MAIN')!;
      const targetDate = getNextWeekdayYmd(2); // Tuesday

      const lineCustomer = await createCustomer(
        repo,
        'U77777777777777777777777777777777',
        'LINE顧客',
      );
      const manualCustomer = await createCustomer(
        repo,
        'MANUAL:walkin-001',
        '現場手動客',
      );

      // 1. Due PENDING booking with real LINE user -> should be SENT
      const b1 = await createBookingAtomic({
        tenantId: DEMO_TENANT_ID,
        customerId: lineCustomer.id,
        serviceId: mainService.id,
        startAt: new Date(
          zonedTimeToUtcMs(targetDate, '11:00', 'Asia/Taipei'),
        ).toISOString(),
        source: 'LIFF',
        idempotencyKey: 'cron-b1',
        repo,
      });

      // 2. Cancelled booking -> should be SKIPPED
      const b2 = await createBookingAtomic({
        tenantId: DEMO_TENANT_ID,
        customerId: lineCustomer.id,
        serviceId: mainService.id,
        startAt: new Date(
          zonedTimeToUtcMs(targetDate, '14:00', 'Asia/Taipei'),
        ).toISOString(),
        source: 'LIFF',
        idempotencyKey: 'cron-b2',
        repo,
      });
      await updateBookingStatus({
        tenantId: DEMO_TENANT_ID,
        bookingId: b2.booking.id,
        status: 'CANCELLED',
        repo,
      });

      // 3. MANUAL: customer booking -> should be SKIPPED
      const b3 = await createBookingAtomic({
        tenantId: DEMO_TENANT_ID,
        customerId: manualCustomer.id,
        serviceId: mainService.id,
        startAt: new Date(
          zonedTimeToUtcMs(targetDate, '16:30', 'Asia/Taipei'),
        ).toISOString(),
        source: 'MANUAL',
        idempotencyKey: 'cron-b3',
        repo,
      });

      // Drain any pre-seeded due demo reminders so our test measures strictly our 3 jobs
      const preExistingDue = await repo.claimDueReminders(
        new Date(Date.now() + 86_400_000).toISOString(),
        100,
      );
      for (const oldJob of preExistingDue) {
        await repo.updateReminderJob(oldJob.tenantId, oldJob.id, {
          status: 'SKIPPED',
        });
      }

      // Force all 3 reminder jobs to be due right now (scheduledAt in the past)
      const pastIso = new Date(Date.now() - 60_000).toISOString();
      for (const bkId of [b1.booking.id, b2.booking.id, b3.booking.id]) {
        await repo.upsertReminderJob({
          id: crypto.randomUUID(),
          tenantId: DEMO_TENANT_ID,
          bookingId: bkId,
          reminderType: 'PRE_VISIT_24H',
          scheduledAt: pastIso,
          status: 'PENDING',
          retryCount: 0,
          lastError: null,
          sentAt: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }

      const pushCalls: Array<{ to: string }> = [];
      globalThis.fetch = vi.fn(async (_url, init) => {
        if (init?.body) {
          pushCalls.push(JSON.parse(String(init.body)) as { to: string });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }) as typeof fetch;

      const cronRes = await postCronReminders(
        new Request('http://localhost/api/cron/reminders', {
          method: 'POST',
          headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
        }),
      );
      expect(cronRes.status).toBe(200);
      const cronJson = (await cronRes.json()) as {
        data: { claimed: number; sent: number; skipped: number; failed: number };
      };
      expect(cronJson.data.claimed).toBe(3);
      expect(cronJson.data.sent).toBe(1);
      expect(cronJson.data.skipped).toBe(2);
      expect(cronJson.data.failed).toBe(0);

      // Exactly 1 LINE Push call was made, strictly to the real LINE customer
      expect(pushCalls.length).toBe(1);
      expect(pushCalls[0]?.to).toBe(lineCustomer.lineUserId);
    });
  });
});
