import crypto from 'node:crypto';
import type { CronRemindersResponse } from '@contracts/api';
import { createTraceId, okResponse } from '@/lib/http/response';
import { verifyCronSecret } from '@/lib/security/auth';
import { getRepository } from '@/lib/db';
import { decryptField } from '@/lib/security/crypto';
import { redactPII } from '@/lib/security/pii';
import { logStructured } from '@/lib/security/logger';
import { LineMessageDispatcher } from '@/lib/line/dispatcher';
import { buildReminderConfirmFlex } from '@/lib/line/flex-builders';
import {
  formatLocalDateTimeLabel,
  handleRouteError,
} from '@/app/api/_lib/helpers';

const MAX_BATCH_SIZE = 50;
const BASE_RETRY_BACKOFF_MS = 5 * 60_000; // 5m -> 10m -> 20m -> 40m

export async function POST(req: Request) {
  const traceId = createTraceId();
  const route = '/api/cron/reminders';

  try {
    verifyCronSecret(req);
    const repo = getRepository();
    const dispatcher = new LineMessageDispatcher({ repo });

    const now = new Date();
    const nowIso = now.toISOString();
    const dueJobs = await repo.claimDueReminders(nowIso, MAX_BATCH_SIZE);

    let sent = 0;
    let skipped = 0;
    let failed = 0;

    for (const job of dueJobs) {
      const [tenant, booking, lineConfig] = await Promise.all([
        repo.getTenantById(job.tenantId),
        repo.getBookingById(job.tenantId, job.bookingId),
        repo.getLineConfig(job.tenantId),
      ]);

      const customer = booking
        ? await repo.getCustomerById(job.tenantId, booking.customerId)
        : null;

      // Skip if booking is no longer PENDING, tenant suspended, manual customer, or LINE inactive
      if (
        !tenant ||
        tenant.status === 'SUSPENDED' ||
        !booking ||
        booking.status !== 'PENDING' ||
        !customer ||
        customer.lineUserId.startsWith('MANUAL:') ||
        !lineConfig ||
        !lineConfig.isActive
      ) {
        await repo.updateReminderJob(job.tenantId, job.id, {
          status: 'SKIPPED',
          lastError: null,
        });
        skipped += 1;
        continue;
      }

      try {
        const channelAccessToken = decryptField(
          lineConfig.channelAccessTokenEncrypted,
          `${tenant.id}:channel_access_token`,
        );

        const addonNames = booking.addonSnapshots.map((a) => a.name);
        const serviceSummary =
          addonNames.length > 0
            ? `${booking.serviceNameSnapshot} + ${addonNames.join('、')}`
            : booking.serviceNameSnapshot;

        const formattedDateTime = formatLocalDateTimeLabel(
          booking.startAt,
          tenant.timezone,
        );

        const flexMessage = buildReminderConfirmFlex({
          bookingId: booking.id,
          customerName: customer.displayName,
          tenantName: tenant.name,
          serviceSummary,
          formattedDateTime,
          paymentNotice: tenant.paymentNotice,
        });

        await dispatcher.pushMessages({
          tenantId: tenant.id,
          customerId: customer.id,
          channelAccessToken,
          lineUserId: customer.lineUserId,
          messages: [flexMessage],
          purpose: 'REMINDER',
          now,
        });

        const sentIso = new Date().toISOString();
        await repo.updateReminderJob(job.tenantId, job.id, {
          status: 'SENT',
          sentAt: sentIso,
          lastError: null,
        });

        await repo.appendConversationLog({
          id: crypto.randomUUID(),
          tenantId: tenant.id,
          customerId: customer.id,
          lineEventId: null,
          direction: 'OUTBOUND',
          senderType: 'SYSTEM',
          deliveryChannel: 'PUSH',
          contentRedacted: `[REMINDER] ${formattedDateTime} ${serviceSummary}`,
          aiIntent: null,
          toolCallsJson: null,
          tokenInput: 0,
          tokenOutput: 0,
          latencyMs: null,
          createdAt: sentIso,
        });

        sent += 1;
      } catch (err) {
        const nextRetryCount = job.retryCount + 1;
        const backoffMs =
          BASE_RETRY_BACKOFF_MS * Math.pow(2, nextRetryCount);
        const nextScheduledAt = new Date(
          Date.now() + backoffMs,
        ).toISOString();
        const safeErr = redactPII(
          err instanceof Error ? err.message : 'Reminder push failed',
        ).slice(0, 200);

        await repo.updateReminderJob(job.tenantId, job.id, {
          status: 'FAILED',
          retryCount: nextRetryCount,
          lastError: safeErr,
          scheduledAt: nextScheduledAt,
        });

        logStructured({
          level: 'WARN',
          traceId,
          tenantId: job.tenantId,
          action: 'CRON_REMINDER_PUSH_FAILED',
          route,
          message: safeErr,
          details: {
            jobId: job.id,
            bookingId: job.bookingId,
            retryCount: nextRetryCount,
            nextScheduledAt,
          },
        });

        failed += 1;
      }
    }

    const data: CronRemindersResponse = {
      claimed: dueJobs.length,
      sent,
      skipped,
      failed,
    };
    return okResponse(data, traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route);
  }
}
