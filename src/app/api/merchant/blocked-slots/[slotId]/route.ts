import type { DeleteBlockedSlotResponse } from '@contracts/api';
import { AppError, createTraceId, okResponse } from '@/lib/http/response';
import { verifyMerchantAuth } from '@/lib/security/auth';
import { getRepository } from '@/lib/db';
import { handleRouteError } from '@/app/api/_lib/helpers';

export async function DELETE(
  req: Request,
  context: { readonly params: Promise<{ readonly slotId: string }> },
) {
  const traceId = createTraceId();
  const { slotId } = await context.params;
  const route = `/api/merchant/blocked-slots/${slotId}`;
  let tenantId: string | null = null;

  try {
    const auth = await verifyMerchantAuth(req);
    tenantId = auth.tenantId;
    const repo = getRepository();

    const deleted = await repo.deleteBlockedSlot(auth.tenantId, slotId);
    if (!deleted) {
      throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到指定的封鎖時段。');
    }

    const data: DeleteBlockedSlotResponse = { deleted: true };
    return okResponse(data, traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}
