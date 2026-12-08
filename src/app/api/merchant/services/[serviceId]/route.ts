import { z } from 'zod';
import {
  VALIDATION_CONSTANTS,
  type DeleteServiceResponse,
} from '@contracts/api';
import { AppError, createTraceId, okResponse } from '@/lib/http/response';
import { verifyMerchantAuth } from '@/lib/security/auth';
import { getRepository } from '@/lib/db';
import {
  handleRouteError,
  parseJsonBody,
  toServiceDto,
} from '@/app/api/_lib/helpers';

const UpdateServiceSchema = z.object({
  serviceType: z.enum(['MAIN', 'ADDON']).optional(),
  name: z
    .string()
    .trim()
    .min(VALIDATION_CONSTANTS.SERVICE_NAME_MIN_LENGTH)
    .max(VALIDATION_CONSTANTS.SERVICE_NAME_MAX_LENGTH)
    .optional(),
  description: z
    .string()
    .trim()
    .max(VALIDATION_CONSTANTS.SERVICE_DESCRIPTION_MAX_LENGTH)
    .nullable()
    .optional(),
  priceTwd: z
    .number()
    .int()
    .min(VALIDATION_CONSTANTS.SERVICE_PRICE_MIN)
    .max(VALIDATION_CONSTANTS.SERVICE_PRICE_MAX)
    .optional(),
  durationMinutes: z
    .number()
    .int()
    .min(VALIDATION_CONSTANTS.SERVICE_DURATION_MIN)
    .max(VALIDATION_CONSTANTS.SERVICE_DURATION_MAX)
    .optional(),
  bufferMinutes: z
    .number()
    .int()
    .min(VALIDATION_CONSTANTS.BUFFER_MINUTES_MIN)
    .max(VALIDATION_CONSTANTS.BUFFER_MINUTES_MAX)
    .optional(),
  requiresRemovalOption: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
  isActive: z.boolean().optional(),
});

export async function PATCH(
  req: Request,
  context: { readonly params: Promise<{ readonly serviceId: string }> },
) {
  const traceId = createTraceId();
  const { serviceId } = await context.params;
  const route = `/api/merchant/services/${serviceId}`;
  let tenantId: string | null = null;

  try {
    const auth = await verifyMerchantAuth(req);
    tenantId = auth.tenantId;
    const body = await parseJsonBody(req, UpdateServiceSchema);
    const repo = getRepository();

    const updated = await repo.updateService(auth.tenantId, serviceId, {
      ...(body.serviceType !== undefined ? { serviceType: body.serviceType } : {}),
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.description !== undefined ? { description: body.description } : {}),
      ...(body.priceTwd !== undefined ? { priceTwd: body.priceTwd } : {}),
      ...(body.durationMinutes !== undefined
        ? { durationMinutes: body.durationMinutes }
        : {}),
      ...(body.bufferMinutes !== undefined
        ? { bufferMinutes: body.bufferMinutes }
        : {}),
      ...(body.requiresRemovalOption !== undefined
        ? { requiresRemovalOption: body.requiresRemovalOption }
        : {}),
      ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
      ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
    });

    if (!updated) {
      throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到指定的服務項目。');
    }

    return okResponse(toServiceDto(updated), traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}

export async function DELETE(
  req: Request,
  context: { readonly params: Promise<{ readonly serviceId: string }> },
) {
  const traceId = createTraceId();
  const { serviceId } = await context.params;
  const route = `/api/merchant/services/${serviceId}`;
  let tenantId: string | null = null;

  try {
    const auth = await verifyMerchantAuth(req);
    tenantId = auth.tenantId;
    const repo = getRepository();

    const result = await repo.deleteService(auth.tenantId, serviceId);
    if (!result.deleted) {
      throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到指定的服務項目。');
    }

    const data: DeleteServiceResponse = {
      deleted: true,
      softDeleted: result.softDeleted,
    };
    return okResponse(data, traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}
