import crypto from 'node:crypto';
import { VALIDATION_CONSTANTS } from '@contracts/api';
import { safeEqual } from '@/lib/security/crypto';

/**
 * Compute Base64(HMAC-SHA256(rawBody, channelSecret)) per LINE Messaging API specification.
 */
export function computeLineSignature(
  rawBody: string | Buffer,
  channelSecret: string,
): string {
  return crypto
    .createHmac('sha256', channelSecret)
    .update(rawBody)
    .digest('base64');
}

/**
 * Verify X-Line-Signature against raw request body using constant-time comparison (SEC-03).
 */
export function verifyLineSignature(
  rawBody: string | Buffer,
  signature: string | null | undefined,
  channelSecret: string,
): boolean {
  if (!signature || !channelSecret) {
    return false;
  }
  const trimmedSig = signature.trim();
  if (trimmedSig.length === 0) {
    return false;
  }
  const expected = computeLineSignature(rawBody, channelSecret);
  return safeEqual(trimmedSig, expected);
}

/**
 * Verify LINE webhook event timestamp is within the 5-minute (300,000ms) anti-replay window (SEC-03).
 */
export function isEventTimestampFresh(
  timestampMs: number,
  nowMs: number = Date.now(),
): boolean {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) {
    return false;
  }
  return Math.abs(nowMs - timestampMs) <= VALIDATION_CONSTANTS.WEBHOOK_REPLAY_WINDOW_MS;
}
