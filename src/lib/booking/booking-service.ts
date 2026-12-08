import crypto from 'node:crypto';
import {
  ACTIVE_BOOKING_STATUSES,
  VALID_BOOKING_TRANSITIONS,
  type BookingAddonSnapshotDto,
  type BookingSource,
  type BookingStatus,
} from '@contracts/api';
import { AppError } from '@/lib/http/response';
import {
  getRepository,
  type BookingRecord,
  type BookMateRepository,
  type ServiceRecord,
  type TenantRecord,
} from '@/lib/db';
import {
  findFreeStaffSlotIndex,
  formatLocalDateYmd,
  getLocalDateParts,
  resolveTenantAndServices,
  zonedTimeToUtcMs,
} from '@/lib/booking/slot-engine';

export interface CreateBookingAtomicInput {
  readonly tenantId: string;
  readonly customerId: string;
  readonly serviceId: string;
  readonly addonServiceIds?: ReadonlyArray<string>;
  readonly startAt: string; // ISO-8601 UTC
  readonly source: BookingSource;
  readonly customerNote?: string | null;
  readonly merchantNote?: string | null;
  readonly idempotencyKey?: string | null;
  readonly now?: Date;
  readonly repo?: BookMateRepository;
}

export interface CreateBookingAtomicResult {
  readonly booking: BookingRecord;
  readonly tenant: TenantRecord;
  readonly mainService: ServiceRecord;
  readonly addonServices: ReadonlyArray<ServiceRecord>;
  readonly deduplicated: boolean;
}

async function verifyWithinBusinessHoursAndFindStaff(params: {
  readonly repo: BookMateRepository;
  readonly tenant: TenantRecord;
  readonly startMs: number;
  readonly endMs: number;
  readonly excludeBookingId?: string;
}): Promise<number> {
  const { repo, tenant, startMs, endMs, excludeBookingId } = params;
  const tz = tenant.timezone || 'Asia/Taipei';
  const startDate = new Date(startMs);
  const dateYmd = formatLocalDateYmd(startDate, tz);
  const localParts = getLocalDateParts(startDate, tz);

  const businessHours = await repo.getBusinessHours(tenant.id);
  const dayHour = businessHours.find((h) => h.dayOfWeek === localParts.dayOfWeek);

  if (!dayHour || dayHour.isClosed) {
    throw new AppError(
      'BOOKING_SLOT_CONFLICT',
      409,
      '該日期為店家公休日，請選擇其他營業日期。',
    );
  }

  const openUtcMs = zonedTimeToUtcMs(dateYmd, dayHour.openTime, tz);
  const closeUtcMs = zonedTimeToUtcMs(dateYmd, dayHour.closeTime, tz);

  if (startMs < openUtcMs || endMs > closeUtcMs) {
    throw new AppError(
      'BOOKING_SLOT_CONFLICT',
      409,
      '所選時段超出當日營業時間，請選擇其他可用時段。',
    );
  }

  const startIso = new Date(startMs).toISOString();
  const endIso = new Date(endMs).toISOString();

  const [blockedSlots, bookings] = await Promise.all([
    repo.listBlockedSlots(tenant.id, startIso, endIso),
    repo.listBookingsInRange(tenant.id, startIso, endIso),
  ]);
  const activeBookings = bookings.filter((b) =>
    ACTIVE_BOOKING_STATUSES.includes(b.status),
  );

  const freeStaffIdx = findFreeStaffSlotIndex({
    maxStaffSlots: tenant.maxStaffSlots,
    slotStartMs: startMs,
    slotEndMs: endMs,
    blockedSlots,
    activeBookings,
    excludeBookingId,
  });

  if (freeStaffIdx === null) {
    throw new AppError(
      'BOOKING_SLOT_CONFLICT',
      409,
      '此時段剛剛已被預約或已封鎖，請選擇其他可用時段。',
    );
  }

  return freeStaffIdx;
}

/**
 * Atomically create a booking with full tenant isolation, idempotency,
 * business hours validation, anti-double-booking lock, and reminder scheduling.
 */
export async function createBookingAtomic(
  input: CreateBookingAtomicInput,
): Promise<CreateBookingAtomicResult> {
  const repo = input.repo ?? getRepository();
  const nowMs = (input.now ?? new Date()).getTime();

  const {
    tenant,
    mainService,
    addonServices,
    totalServiceDurationMinutes,
    occupiedMinutes,
    totalPriceTwd,
  } = await resolveTenantAndServices({
    repo,
    tenantId: input.tenantId,
    serviceId: input.serviceId,
    addonServiceIds: input.addonServiceIds,
  });

  // Check idempotency key first
  if (input.idempotencyKey) {
    const existing = await repo.findBookingByIdempotencyKey(
      tenant.id,
      input.idempotencyKey,
    );
    if (existing) {
      return {
        booking: existing,
        tenant,
        mainService,
        addonServices,
        deduplicated: true,
      };
    }
  }

  const customer = await repo.getCustomerById(tenant.id, input.customerId);
  if (!customer) {
    throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到指定的顧客資料。');
  }

  const startMs = Date.parse(input.startAt);
  if (Number.isNaN(startMs)) {
    throw new AppError('VALIDATION_ERROR', 400, '預約開始時間格式無效。');
  }
  if (startMs <= nowMs) {
    throw new AppError(
      'VALIDATION_ERROR',
      400,
      '預約時間不可早於或等於目前時間。',
    );
  }

  const endMs = startMs + occupiedMinutes * 60_000;
  const staffSlotIndex = await verifyWithinBusinessHoursAndFindStaff({
    repo,
    tenant,
    startMs,
    endMs,
  });

  const addonSnapshots: ReadonlyArray<BookingAddonSnapshotDto> =
    addonServices.map((a) => ({
      serviceId: a.id,
      name: a.name,
      priceTwd: a.priceTwd,
      durationMinutes: a.durationMinutes,
    }));

  const nowIso = new Date(nowMs).toISOString();
  const bookingRecord: BookingRecord = {
    id: crypto.randomUUID(),
    tenantId: tenant.id,
    customerId: customer.id,
    serviceId: mainService.id,
    addonServiceIds: addonServices.map((a) => a.id),
    addonSnapshots,
    staffSlotIndex,
    startAt: new Date(startMs).toISOString(),
    endAt: new Date(endMs).toISOString(),
    totalDurationMinutes: totalServiceDurationMinutes,
    status: 'PENDING',
    source: input.source,
    serviceNameSnapshot: mainService.name,
    priceTwdSnapshot: totalPriceTwd,
    customerNote: input.customerNote?.trim() || null,
    merchantNote: input.merchantNote?.trim() || null,
    idempotencyKey: input.idempotencyKey ?? null,
    confirmedAt: null,
    cancelledAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const inserted = await repo.insertBookingAtomic(bookingRecord);

  // Schedule pre-visit reminder if enabled and scheduled time is in the future
  if (tenant.reminderEnabled) {
    const scheduledMs = startMs - tenant.reminderHoursBefore * 3_600_000;
    if (scheduledMs > nowMs) {
      await repo.upsertReminderJob({
        id: crypto.randomUUID(),
        tenantId: tenant.id,
        bookingId: inserted.id,
        reminderType: 'PRE_VISIT_24H',
        scheduledAt: new Date(scheduledMs).toISOString(),
        status: 'PENDING',
        retryCount: 0,
        lastError: null,
        sentAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }
  }

  return {
    booking: inserted,
    tenant,
    mainService,
    addonServices,
    deduplicated: false,
  };
}

export interface UpdateBookingStatusInput {
  readonly tenantId: string;
  readonly bookingId: string;
  readonly status: BookingStatus;
  readonly merchantNote?: string | null;
  readonly now?: Date;
  readonly repo?: BookMateRepository;
}

/**
 * Transition booking status with ADR-001 state machine validation.
 * Automatically marks pending reminders as SKIPPED on CANCELLED/COMPLETED/NO_SHOW.
 */
export async function updateBookingStatus(
  input: UpdateBookingStatusInput,
): Promise<BookingRecord> {
  const repo = input.repo ?? getRepository();
  const nowIso = (input.now ?? new Date()).toISOString();

  const existing = await repo.getBookingById(input.tenantId, input.bookingId);
  if (!existing) {
    throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到指定的預約紀錄。');
  }

  if (existing.status !== input.status) {
    const allowed = VALID_BOOKING_TRANSITIONS[existing.status];
    if (!allowed.includes(input.status)) {
      throw new AppError(
        'INVALID_STATE_TRANSITION',
        409,
        `預約目前狀態為 ${existing.status}，無法轉換為 ${input.status}。`,
      );
    }
  }

  const patch: Partial<
    Pick<
      BookingRecord,
      'status' | 'merchantNote' | 'confirmedAt' | 'cancelledAt'
    >
  > = {
    status: input.status,
    ...(input.merchantNote !== undefined
      ? { merchantNote: input.merchantNote }
      : {}),
    ...(input.status === 'CONFIRMED' && !existing.confirmedAt
      ? { confirmedAt: nowIso }
      : {}),
    ...(input.status === 'CANCELLED' && !existing.cancelledAt
      ? { cancelledAt: nowIso }
      : {}),
  };

  const updated = await repo.updateBookingAtomic(
    input.tenantId,
    input.bookingId,
    patch,
    false,
  );
  if (!updated) {
    throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到指定的預約紀錄。');
  }

  // Skip pending reminders on terminal states
  if (
    input.status === 'CANCELLED' ||
    input.status === 'COMPLETED' ||
    input.status === 'NO_SHOW'
  ) {
    await repo.skipPendingRemindersForBooking(input.tenantId, input.bookingId);
  }

  // Increment customer no-show counter when newly marked NO_SHOW
  if (input.status === 'NO_SHOW' && existing.status !== 'NO_SHOW') {
    const customer = await repo.getCustomerById(
      input.tenantId,
      existing.customerId,
    );
    if (customer) {
      await repo.updateCustomer(input.tenantId, customer.id, {
        noShowCount: customer.noShowCount + 1,
      });
    }
  }

  return updated;
}

export interface RescheduleBookingInput {
  readonly tenantId: string;
  readonly bookingId: string;
  readonly newStartAt: string; // ISO-8601 UTC
  readonly newStatus?: BookingStatus;
  readonly merchantNote?: string | null;
  readonly now?: Date;
  readonly repo?: BookMateRepository;
}

/**
 * Reschedule an active booking using the same anti-double-booking lock and business hours validation.
 */
export async function rescheduleBooking(
  input: RescheduleBookingInput,
): Promise<BookingRecord> {
  const repo = input.repo ?? getRepository();
  const nowMs = (input.now ?? new Date()).getTime();
  const nowIso = new Date(nowMs).toISOString();

  const tenant = await repo.getTenantById(input.tenantId);
  if (!tenant) {
    throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到指定的店家。');
  }

  const existing = await repo.getBookingById(input.tenantId, input.bookingId);
  if (!existing) {
    throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到指定的預約紀錄。');
  }

  if (!ACTIVE_BOOKING_STATUSES.includes(existing.status)) {
    throw new AppError(
      'INVALID_STATE_TRANSITION',
      409,
      '已取消、已完成或爽約的預約無法改期。',
    );
  }

  const newStartMs = Date.parse(input.newStartAt);
  if (Number.isNaN(newStartMs)) {
    throw new AppError('VALIDATION_ERROR', 400, '新的預約開始時間格式無效。');
  }
  if (newStartMs <= nowMs) {
    throw new AppError(
      'VALIDATION_ERROR',
      400,
      '新的預約時間不可早於或等於目前時間。',
    );
  }

  const originalOccupiedMs = Date.parse(existing.endAt) - Date.parse(existing.startAt);
  const newEndMs = newStartMs + originalOccupiedMs;

  const staffSlotIndex = await verifyWithinBusinessHoursAndFindStaff({
    repo,
    tenant,
    startMs: newStartMs,
    endMs: newEndMs,
    excludeBookingId: existing.id,
  });

  const targetStatus = input.newStatus ?? existing.status;
  if (targetStatus !== existing.status) {
    const allowed = VALID_BOOKING_TRANSITIONS[existing.status];
    if (!allowed.includes(targetStatus)) {
      throw new AppError(
        'INVALID_STATE_TRANSITION',
        409,
        `預約目前狀態為 ${existing.status}，無法轉換為 ${targetStatus}。`,
      );
    }
  }

  const updated = await repo.updateBookingAtomic(
    input.tenantId,
    input.bookingId,
    {
      startAt: new Date(newStartMs).toISOString(),
      endAt: new Date(newEndMs).toISOString(),
      staffSlotIndex,
      status: targetStatus,
      ...(input.merchantNote !== undefined
        ? { merchantNote: input.merchantNote }
        : {}),
      ...(targetStatus === 'CONFIRMED' && !existing.confirmedAt
        ? { confirmedAt: nowIso }
        : {}),
    },
    true,
  );

  if (!updated) {
    throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到指定的預約紀錄。');
  }

  // Update reminder job for new time
  if (tenant.reminderEnabled && targetStatus === 'PENDING') {
    const scheduledMs = newStartMs - tenant.reminderHoursBefore * 3_600_000;
    if (scheduledMs > nowMs) {
      await repo.upsertReminderJob({
        id: crypto.randomUUID(),
        tenantId: tenant.id,
        bookingId: updated.id,
        reminderType: 'PRE_VISIT_24H',
        scheduledAt: new Date(scheduledMs).toISOString(),
        status: 'PENDING',
        retryCount: 0,
        lastError: null,
        sentAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    } else {
      await repo.skipPendingRemindersForBooking(tenant.id, updated.id);
    }
  }

  return updated;
}
