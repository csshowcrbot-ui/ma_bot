import {
  ACTIVE_BOOKING_STATUSES,
  VALIDATION_CONSTANTS,
  type AvailableSlotDto,
  type BusinessHourDto,
  type DayOfWeek,
  type LiffAvailabilityResponse,
} from '@contracts/api';
import { AppError } from '@/lib/http/response';
import {
  getRepository,
  type BlockedSlotRecord,
  type BookingRecord,
  type BookMateRepository,
  type ServiceRecord,
  type TenantRecord,
} from '@/lib/db';

// ============================================================================
// Timezone Conversion Helpers (IANA timezone -> UTC, default Asia/Taipei)
// ============================================================================

interface LocalDateParts {
  readonly year: number;
  readonly month: number; // 1..12
  readonly day: number; // 1..31
  readonly hour: number; // 0..23
  readonly minute: number; // 0..59
  readonly second: number; // 0..59
  readonly dayOfWeek: DayOfWeek;
}

const WEEKDAY_MAP: Readonly<Record<string, DayOfWeek>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function getLocalDateParts(date: Date, timeZone: string): LocalDateParts {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  let dayOfWeek: DayOfWeek = 0;

  for (const part of parts) {
    if (part.type === 'year') year = Number(part.value);
    else if (part.type === 'month') month = Number(part.value);
    else if (part.type === 'day') day = Number(part.value);
    else if (part.type === 'hour') hour = Number(part.value) % 24;
    else if (part.type === 'minute') minute = Number(part.value);
    else if (part.type === 'second') second = Number(part.value);
    else if (part.type === 'weekday') {
      dayOfWeek = WEEKDAY_MAP[part.value] ?? 0;
    }
  }

  return { year, month, day, hour, minute, second, dayOfWeek };
}

export function formatLocalDateYmd(date: Date, timeZone: string): string {
  const p = getLocalDateParts(date, timeZone);
  return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export function formatLocalBillingMonth(date: Date, timeZone: string): string {
  const p = getLocalDateParts(date, timeZone);
  return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}`;
}

export function formatLocalTimeHm(date: Date, timeZone: string): string {
  const p = getLocalDateParts(date, timeZone);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

/**
 * Convert local wall-clock time (YYYY-MM-DD + HH:mm in given IANA timezone) into UTC epoch ms.
 */
export function zonedTimeToUtcMs(
  dateYmd: string,
  timeHm: string,
  timeZone: string,
): number {
  const dateParts = dateYmd.split('-').map(Number);
  const timeParts = timeHm.split(':').map(Number);
  const year = dateParts[0] ?? 1970;
  const month = dateParts[1] ?? 1;
  const day = dateParts[2] ?? 1;
  const hour = timeParts[0] ?? 0;
  const minute = timeParts[1] ?? 0;

  // Initial UTC guess treating wall clock as UTC
  const guessUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const guessLocal = getLocalDateParts(new Date(guessUtcMs), timeZone);
  const guessAsUtcMs = Date.UTC(
    guessLocal.year,
    guessLocal.month - 1,
    guessLocal.day,
    guessLocal.hour,
    guessLocal.minute,
    guessLocal.second,
    0,
  );
  const offsetMs = guessAsUtcMs - guessUtcMs;
  const adjustedUtcMs = guessUtcMs - offsetMs;

  // Second pass handles DST transitions cleanly
  const verifyLocal = getLocalDateParts(new Date(adjustedUtcMs), timeZone);
  const verifyAsUtcMs = Date.UTC(
    verifyLocal.year,
    verifyLocal.month - 1,
    verifyLocal.day,
    verifyLocal.hour,
    verifyLocal.minute,
    verifyLocal.second,
    0,
  );
  const finalOffsetMs = verifyAsUtcMs - adjustedUtcMs;
  return guessUtcMs - finalOffsetMs;
}

export function addDaysYmd(dateYmd: string, deltaDays: number): string {
  const parts = dateYmd.split('-').map(Number);
  const utc = new Date(
    Date.UTC(parts[0] ?? 1970, (parts[1] ?? 1) - 1, (parts[2] ?? 1) + deltaDays),
  );
  return `${String(utc.getUTCFullYear()).padStart(4, '0')}-${String(utc.getUTCMonth() + 1).padStart(2, '0')}-${String(utc.getUTCDate()).padStart(2, '0')}`;
}

function parseMinutesOfDay(hm: string): number {
  const parts = hm.split(':').map(Number);
  return (parts[0] ?? 0) * 60 + (parts[1] ?? 0);
}

function formatMinutesOfDay(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function rangesOverlap(
  aStartMs: number,
  aEndMs: number,
  bStartMs: number,
  bEndMs: number,
): boolean {
  return aStartMs < bEndMs && bStartMs < aEndMs;
}

// ============================================================================
// Core Slot Availability Checkers
// ============================================================================

export function findFreeStaffSlotIndex(params: {
  readonly maxStaffSlots: number;
  readonly slotStartMs: number;
  readonly slotEndMs: number;
  readonly blockedSlots: ReadonlyArray<BlockedSlotRecord>;
  readonly activeBookings: ReadonlyArray<BookingRecord>;
  readonly excludeBookingId?: string;
}): number | null {
  const {
    maxStaffSlots,
    slotStartMs,
    slotEndMs,
    blockedSlots,
    activeBookings,
    excludeBookingId,
  } = params;

  // Check full-shop blocked slots (staffSlotIndex === null)
  for (const blk of blockedSlots) {
    if (
      blk.staffSlotIndex === null &&
      rangesOverlap(
        slotStartMs,
        slotEndMs,
        Date.parse(blk.startAt),
        Date.parse(blk.endAt),
      )
    ) {
      return null;
    }
  }

  // Scan staff tracks 1..maxStaffSlots
  for (let staffIdx = 1; staffIdx <= maxStaffSlots; staffIdx += 1) {
    const blockedForStaff = blockedSlots.some(
      (blk) =>
        blk.staffSlotIndex === staffIdx &&
        rangesOverlap(
          slotStartMs,
          slotEndMs,
          Date.parse(blk.startAt),
          Date.parse(blk.endAt),
        ),
    );
    if (blockedForStaff) {
      continue;
    }

    const bookedForStaff = activeBookings.some(
      (b) =>
        b.staffSlotIndex === staffIdx &&
        (!excludeBookingId || b.id !== excludeBookingId) &&
        ACTIVE_BOOKING_STATUSES.includes(b.status) &&
        rangesOverlap(
          slotStartMs,
          slotEndMs,
          Date.parse(b.startAt),
          Date.parse(b.endAt),
        ),
    );
    if (!bookedForStaff) {
      return staffIdx;
    }
  }

  return null;
}

async function computeSlotsForSingleDay(params: {
  readonly repo: BookMateRepository;
  readonly tenant: TenantRecord;
  readonly businessHours: ReadonlyArray<BusinessHourDto>;
  readonly date: string;
  readonly occupiedMinutes: number;
  readonly nowMs: number;
}): Promise<ReadonlyArray<AvailableSlotDto>> {
  const { repo, tenant, businessHours, date, occupiedMinutes, nowMs } = params;
  const tz = tenant.timezone || 'Asia/Taipei';

  const dayStartUtcMs = zonedTimeToUtcMs(date, '00:00', tz);
  const localParts = getLocalDateParts(new Date(dayStartUtcMs), tz);
  const dayHour = businessHours.find((h) => h.dayOfWeek === localParts.dayOfWeek);

  if (!dayHour || dayHour.isClosed) {
    return [];
  }

  const openMinutes = parseMinutesOfDay(dayHour.openTime);
  const closeMinutes = parseMinutesOfDay(dayHour.closeTime);
  const step = dayHour.slotIntervalMinutes;

  if (closeMinutes <= openMinutes || occupiedMinutes <= 0) {
    return [];
  }

  const openUtcIso = new Date(
    zonedTimeToUtcMs(date, dayHour.openTime, tz),
  ).toISOString();
  const closeUtcIso = new Date(
    zonedTimeToUtcMs(date, dayHour.closeTime, tz),
  ).toISOString();

  const [blockedSlots, bookings] = await Promise.all([
    repo.listBlockedSlots(tenant.id, openUtcIso, closeUtcIso),
    repo.listBookingsInRange(tenant.id, openUtcIso, closeUtcIso),
  ]);
  const activeBookings = bookings.filter((b) =>
    ACTIVE_BOOKING_STATUSES.includes(b.status),
  );

  const slots: AvailableSlotDto[] = [];
  for (
    let startMin = openMinutes;
    startMin + occupiedMinutes <= closeMinutes;
    startMin += step
  ) {
    const label = formatMinutesOfDay(startMin);
    const slotStartMs = zonedTimeToUtcMs(date, label, tz);
    if (slotStartMs <= nowMs) {
      continue;
    }
    const slotEndMs = slotStartMs + occupiedMinutes * 60_000;

    const freeStaff = findFreeStaffSlotIndex({
      maxStaffSlots: tenant.maxStaffSlots,
      slotStartMs,
      slotEndMs,
      blockedSlots,
      activeBookings,
    });

    if (freeStaff !== null) {
      slots.push({
        startAt: new Date(slotStartMs).toISOString(),
        endAt: new Date(slotEndMs).toISOString(),
        localLabel: label,
        available: true,
      });
    }
  }

  return slots;
}

export interface ComputeAvailableSlotsInput {
  readonly tenantId: string;
  readonly date: string; // YYYY-MM-DD in tenant timezone
  readonly serviceId: string;
  readonly addonServiceIds?: ReadonlyArray<string>;
  readonly now?: Date;
  readonly repo?: BookMateRepository;
  readonly lookaheadDays?: number;
}

export async function resolveTenantAndServices(params: {
  readonly repo: BookMateRepository;
  readonly tenantId: string;
  readonly serviceId: string;
  readonly addonServiceIds?: ReadonlyArray<string>;
}): Promise<{
  readonly tenant: TenantRecord;
  readonly mainService: ServiceRecord;
  readonly addonServices: ReadonlyArray<ServiceRecord>;
  readonly totalServiceDurationMinutes: number;
  readonly occupiedMinutes: number;
  readonly totalPriceTwd: number;
}> {
  const { repo, tenantId, serviceId, addonServiceIds = [] } = params;

  const tenant = await repo.getTenantByIdOrSlug(tenantId);
  if (!tenant) {
    throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到指定的店家。');
  }
  if (tenant.status === 'SUSPENDED') {
    throw new AppError('FORBIDDEN', 403, '此店家目前暫停線上預約服務。');
  }

  const mainService = await repo.getServiceById(tenant.id, serviceId);
  if (
    !mainService ||
    !mainService.isActive ||
    mainService.serviceType !== 'MAIN'
  ) {
    throw new AppError(
      'RESOURCE_NOT_FOUND',
      404,
      '找不到指定的主服務項目或該服務已下架。',
    );
  }

  const uniqueAddonIds = Array.from(
    new Set(addonServiceIds.map((id) => id.trim()).filter((id) => id.length > 0)),
  );
  const addonServices: ServiceRecord[] = [];

  for (const addonId of uniqueAddonIds) {
    const addon = await repo.getServiceById(tenant.id, addonId);
    if (!addon || !addon.isActive || addon.serviceType !== 'ADDON') {
      throw new AppError(
        'VALIDATION_ERROR',
        400,
        '包含無效或已下架的加購服務項目。',
      );
    }
    addonServices.push(addon);
  }

  const addonDuration = addonServices.reduce(
    (sum, a) => sum + a.durationMinutes,
    0,
  );
  const addonPrice = addonServices.reduce((sum, a) => sum + a.priceTwd, 0);
  const totalServiceDurationMinutes = mainService.durationMinutes + addonDuration;
  const occupiedMinutes =
    totalServiceDurationMinutes + mainService.bufferMinutes;
  const totalPriceTwd = mainService.priceTwd + addonPrice;

  return {
    tenant,
    mainService,
    addonServices,
    totalServiceDurationMinutes,
    occupiedMinutes,
    totalPriceTwd,
  };
}

/**
 * Compute real available booking slots for a given tenant, date, main service, and add-ons.
 */
export async function computeAvailableSlots(
  input: ComputeAvailableSlotsInput,
): Promise<LiffAvailabilityResponse> {
  if (!VALIDATION_CONSTANTS.DATE_YYYY_MM_DD_REGEX.test(input.date)) {
    throw new AppError(
      'VALIDATION_ERROR',
      400,
      '日期格式錯誤，請使用 YYYY-MM-DD 格式。',
    );
  }

  const repo = input.repo ?? getRepository();
  const nowMs = (input.now ?? new Date()).getTime();
  const lookaheadDays = input.lookaheadDays ?? 14;

  const {
    tenant,
    totalServiceDurationMinutes,
    occupiedMinutes,
    totalPriceTwd,
  } = await resolveTenantAndServices({
    repo,
    tenantId: input.tenantId,
    serviceId: input.serviceId,
    addonServiceIds: input.addonServiceIds,
  });

  const businessHours = await repo.getBusinessHours(tenant.id);

  const slots = await computeSlotsForSingleDay({
    repo,
    tenant,
    businessHours,
    date: input.date,
    occupiedMinutes,
    nowMs,
  });

  let nextAvailableDate: string | null = null;
  if (slots.length === 0 && lookaheadDays > 0) {
    for (let offset = 1; offset <= lookaheadDays; offset += 1) {
      const candidateDate = addDaysYmd(input.date, offset);
      const candidateSlots = await computeSlotsForSingleDay({
        repo,
        tenant,
        businessHours,
        date: candidateDate,
        occupiedMinutes,
        nowMs,
      });
      if (candidateSlots.length > 0) {
        nextAvailableDate = candidateDate;
        break;
      }
    }
  }

  return {
    date: input.date,
    timezone: tenant.timezone,
    totalDurationMinutes: totalServiceDurationMinutes,
    totalPriceTwd,
    slots,
    nextAvailableDate,
  };
}
