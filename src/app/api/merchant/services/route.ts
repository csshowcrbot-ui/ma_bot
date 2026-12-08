import crypto from 'node:crypto';
import { z } from 'zod';
import {
  VALIDATION_CONSTANTS,
  type ListServicesResponse,
} from '@contracts/api';
import { createTraceId, okResponse } from '@/lib/http/response';
import { verifyMerchantAuth } from '@/lib/security/auth';
import { getRepository } from '@/lib/db';
import {
  handleRouteError,
  parseJsonBody,
  parseQueryParams,
  toServiceDto,
} from '@/app/api/_lib/helpers';

const ListServicesQuerySchema = z.object({
  includeInactive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});

const CreateServiceSchema = z.object({
  serviceType: z.enum(['MAIN', 'ADDON']),
  name: z
    .string()
    .trim()
    .min(VALIDATION_CONSTANTS.SERVICE_NAME_MIN_LENGTH, '請輸入服務名稱。')
    .max(VALIDATION_CONSTANTS.SERVICE_NAME_MAX_LENGTH, '服務名稱不可超過 40 字。'),
  description: z
    .string()
    .trim()
    .max(VALIDATION_CONSTANTS.SERVICE_DESCRIPTION_MAX_LENGTH, '服務說明不可超過 100 字。')
    .nullable()
    .optional(),
  priceTwd: z
    .number()
    .int()
    .min(VALIDATION_CONSTANTS.SERVICE_PRICE_MIN)
    .max(VALIDATION_CONSTANTS.SERVICE_PRICE_MAX),
  durationMinutes: z
    .number()
    .int()
    .min(VALIDATION_CONSTANTS.SERVICE_DURATION_MIN)
    .max(VALIDATION_CONSTANTS.SERVICE_DURATION_MAX),
  bufferMinutes: z
    .number()
    .int()
    .min(VALIDATION_CONSTANTS.BUFFER_MINUTES_MIN)
    .max(VALIDATION_CONSTANTS.BUFFER_MINUTES_MAX)
    .optional(),
  requiresRemovalOption: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
});

export async function GET(req: Request) {
  const traceId = createTraceId();
  const route = '/api/merchant/services';
  let tenantId: string | null = null;

  try {
    const auth = await verifyMerchantAuth(req);
    tenantId = auth.tenantId;
    const query = parseQueryParams(req, ListServicesQuerySchema);
    const repo = getRepository();

    const records = await repo.listServices(auth.tenantId, {
      includeInactive: query.includeInactive ?? true,
    });
    const data: ListServicesResponse = {
      services: records.map(toServiceDto),
    };
    return okResponse(data, traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}

export async function POST(req: Request) {
  const traceId = createTraceId();
  const route = '/api/merchant/services';
  let tenantId: string | null = null;

  try {
    const auth = await verifyMerchantAuth(req);
    tenantId = auth.tenantId;
    const body = await parseJsonBody(req, CreateServiceSchema);
    const repo = getRepository();

    const nowIso = new Date().toISOString();
    const created = await repo.createService({
      id: crypto.randomUUID(),
      tenantId: auth.tenantId,
      serviceType: body.serviceType,
      name: body.name,
      description: body.description ?? null,
      priceTwd: body.priceTwd,
      durationMinutes: body.durationMinutes,
      bufferMinutes: body.bufferMinutes ?? 0,
      requiresRemovalOption: body.requiresRemovalOption ?? false,
      sortOrder: body.sortOrder ?? 100,
      isActive: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    return okResponse(toServiceDto(created), traceId, 201);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}
