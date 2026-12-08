import crypto from 'node:crypto';
import type {
  AuditLevel,
  AuditLogEntryDto,
  AuditStatus,
  DataSensitivityLevel,
  UserRole,
} from '@contracts/api';
import { redactObject, redactPII } from '@/lib/security/pii';

export interface StructuredLogInput {
  readonly level: AuditLevel;
  readonly traceId: string;
  readonly tenantId?: string | null;
  readonly action: string;
  readonly route?: string;
  readonly eventType?: string;
  readonly latencyMs?: number;
  readonly errorCode?: string;
  readonly message?: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface StructuredLogRecord {
  readonly timestamp: string;
  readonly level: AuditLevel;
  readonly traceId: string;
  readonly tenantId: string | null;
  readonly action: string;
  readonly route?: string;
  readonly eventType?: string;
  readonly latencyMs?: number;
  readonly errorCode?: string;
  readonly message?: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export type LogSink = (serializedJson: string, record: StructuredLogRecord) => void;

const defaultSink: LogSink = (serializedJson, record) => {
  if (record.level === 'CRITICAL') {
    console.error(serializedJson);
  } else if (record.level === 'WARN') {
    console.warn(serializedJson);
  } else {
    console.info(serializedJson);
  }
};

let activeSink: LogSink = defaultSink;

export function setLogSink(sink: LogSink | null): void {
  activeSink = sink ?? defaultSink;
}

/**
 * Emit a structured JSON log with mandatory PII/secret redaction.
 */
export function logStructured(input: StructuredLogInput): StructuredLogRecord {
  const redactedDetails = input.details
    ? (redactObject(input.details) as Record<string, unknown>)
    : undefined;

  const record: StructuredLogRecord = {
    timestamp: new Date().toISOString(),
    level: input.level,
    traceId: input.traceId,
    tenantId: input.tenantId ?? null,
    action: redactPII(input.action),
    ...(input.route !== undefined ? { route: redactPII(input.route) } : {}),
    ...(input.eventType !== undefined ? { eventType: redactPII(input.eventType) } : {}),
    ...(input.latencyMs !== undefined ? { latencyMs: input.latencyMs } : {}),
    ...(input.errorCode !== undefined ? { errorCode: input.errorCode } : {}),
    ...(input.message !== undefined ? { message: redactPII(input.message) } : {}),
    ...(redactedDetails !== undefined ? { details: redactedDetails } : {}),
  };

  const serialized = JSON.stringify(record);
  activeSink(serialized, record);
  return record;
}

export interface CreateAuditLogInput {
  readonly tenantId: string | null;
  readonly level: AuditLevel;
  readonly actorUserId: string | null;
  readonly actorRole: UserRole | 'SYSTEM';
  readonly action: string;
  readonly status: AuditStatus;
  readonly resourceType: string;
  readonly resourceId: string | null;
  readonly sensitivityLevel: DataSensitivityLevel;
  readonly requestId: string | null;
  readonly httpMethod: string | null;
  readonly endpoint: string | null;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface AuditLogWriter {
  appendAuditLog(entry: AuditLogEntryDto): Promise<void>;
}

function sanitizeAuditDetails(
  details?: Readonly<Record<string, unknown>>,
): Readonly<Record<string, string | number | boolean | null>> {
  if (!details) {
    return {};
  }
  const redacted = redactObject(details) as Record<string, unknown>;
  const flattened: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(redacted)) {
    if (
      v === null ||
      typeof v === 'string' ||
      typeof v === 'number' ||
      typeof v === 'boolean'
    ) {
      flattened[k] = v;
    } else if (v !== undefined) {
      flattened[k] = redactPII(JSON.stringify(v));
    }
  }
  return flattened;
}

/**
 * Append-Only Audit Logger (SDD_SECURITY.md §5.3).
 * Always sanitizes details and emits a redacted structured log alongside persisting to repository.
 */
export async function recordAuditLog(
  writer: AuditLogWriter | null,
  input: CreateAuditLogInput,
): Promise<AuditLogEntryDto> {
  const entry: AuditLogEntryDto = {
    id: crypto.randomUUID(),
    tenantId: input.tenantId,
    level: input.level,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: redactPII(input.action),
    status: input.status,
    resourceType: redactPII(input.resourceType),
    resourceId: input.resourceId ? redactPII(input.resourceId) : null,
    sensitivityLevel: input.sensitivityLevel,
    requestId: input.requestId,
    httpMethod: input.httpMethod,
    endpoint: input.endpoint ? redactPII(input.endpoint) : null,
    details: sanitizeAuditDetails(input.details),
    createdAt: new Date().toISOString(),
  };

  logStructured({
    level: entry.level,
    traceId: entry.requestId ?? entry.id,
    tenantId: entry.tenantId,
    action: entry.action,
    route: entry.endpoint ?? undefined,
    details: {
      auditStatus: entry.status,
      actorRole: entry.actorRole,
      resourceType: entry.resourceType,
      resourceId: entry.resourceId,
      sensitivityLevel: entry.sensitivityLevel,
      ...entry.details,
    },
  });

  if (writer) {
    await writer.appendAuditLog(entry);
  }

  return entry;
}
