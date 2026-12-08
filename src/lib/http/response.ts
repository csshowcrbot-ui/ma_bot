import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import type {
  ApiErrorCode,
  ApiErrorDetails,
  ApiErrorResponse,
  ApiSuccessResponse,
} from '@contracts/api';

/**
 * Typed domain / HTTP application error.
 * Never exposes internal stack traces or SQL details to API callers.
 */
export class AppError extends Error {
  public readonly code: ApiErrorCode;
  public readonly status: number;
  public readonly details: ApiErrorDetails | null;

  constructor(
    code: ApiErrorCode,
    status: number,
    message: string,
    details: ApiErrorDetails | null = null,
  ) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function createTraceId(): string {
  return `req_${crypto.randomBytes(12).toString('hex')}`;
}

export function okResponse<T>(
  data: T,
  traceId: string = createTraceId(),
  status: number = 200,
): NextResponse<ApiSuccessResponse<T>> {
  const body: ApiSuccessResponse<T> = {
    ok: true,
    data,
    meta: { traceId },
  };
  return NextResponse.json(body, {
    status,
    headers: {
      'x-trace-id': traceId,
    },
  });
}

const DEFAULT_SAFE_ERROR_MESSAGE = '系統暫時發生異常，請稍後再試或聯繫客服。';

export function errorResponse(
  err: unknown,
  traceId: string = createTraceId(),
): NextResponse<ApiErrorResponse> {
  if (err instanceof AppError) {
    const body: ApiErrorResponse = {
      ok: false,
      error: {
        code: err.code,
        message: err.message,
        details: err.details,
      },
      meta: { traceId },
    };
    return NextResponse.json(body, {
      status: err.status,
      headers: {
        'x-trace-id': traceId,
      },
    });
  }

  // Never leak raw Error.message, stack trace, or SQL details for unexpected errors
  const body: ApiErrorResponse = {
    ok: false,
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: DEFAULT_SAFE_ERROR_MESSAGE,
      details: null,
    },
    meta: { traceId },
  };
  return NextResponse.json(body, {
    status: 500,
    headers: {
      'x-trace-id': traceId,
    },
  });
}
