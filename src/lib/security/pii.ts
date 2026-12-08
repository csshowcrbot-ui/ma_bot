import { VALIDATION_CONSTANTS } from '@contracts/api';

const SENSITIVE_KEY_PATTERN =
  /phone|mobile|secret|token|authorization|password|cookie|lineuserid|line_user_id|apikey|api_key|privatekey|private_key/i;

// Taiwan mobile phone: 0912345678, 0912-345-678, 0912 345 678, +886-912-345-678, +886912345678
const TW_PHONE_IN_TEXT_REGEX =
  /(?:\+?886[-\s]?|0)9\d{2}[-\s]?\d{3}[-\s]?\d{3}/g;

// Taiwan National ID: 1 uppercase/lowercase ASCII letter + [1289] + 8 digits
const TW_NATIONAL_ID_REGEX = /\b[A-Za-z][1289]\d{8}\b/g;

// Email addresses
const EMAIL_IN_TEXT_REGEX =
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

// Bearer tokens (JWT or opaque)
const BEARER_TOKEN_REGEX = /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi;

// LINE user IDs (U + 32 hex chars)
const LINE_USER_ID_REGEX = /\bU[0-9a-f]{32}\b/gi;

// Common secret prefixes (e.g. sk-, ghp_, eyJ JWT)
const SECRET_TOKEN_REGEX =
  /\b(?:eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|sk-[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,})\b/g;

/**
 * Normalize Taiwan mobile phone input:
 * removes whitespace, hyphens, parentheses; converts +8869... or 8869... to 09...
 */
export function normalizeTaiwanPhone(input: string): string {
  const cleaned = input.trim().replace(/[\s\-().]/g, '');
  if (cleaned.startsWith('+88609')) {
    return `09${cleaned.slice(6)}`;
  }
  if (cleaned.startsWith('+8869')) {
    return `0${cleaned.slice(4)}`;
  }
  if (cleaned.startsWith('8869') && cleaned.length === 12) {
    return `0${cleaned.slice(3)}`;
  }
  return cleaned;
}

export function isValidTaiwanPhone(phone: string): boolean {
  const normalized = normalizeTaiwanPhone(phone);
  return VALIDATION_CONSTANTS.TW_PHONE_REGEX.test(normalized);
}

/**
 * Mask Taiwan mobile phone as "0912-***-678".
 * Returns null if input is null/empty.
 */
export function maskPhone(phone: string | null | undefined): string | null {
  if (!phone) {
    return null;
  }
  const normalized = normalizeTaiwanPhone(phone);
  if (VALIDATION_CONSTANTS.TW_PHONE_REGEX.test(normalized)) {
    return `${normalized.slice(0, 4)}-***-${normalized.slice(7)}`;
  }
  if (normalized.length <= 4) {
    return '****';
  }
  return `${normalized.slice(0, 2)}***${normalized.slice(-2)}`;
}

/**
 * Mask customer name for reports/notifications:
 * 1 char -> "*"
 * 2 chars -> "王*"
 * >=3 chars -> "王*明" (first + "*"*(len-2) + last)
 */
export function maskName(name: string | null | undefined): string {
  if (!name) {
    return '';
  }
  const trimmed = name.trim();
  const chars = Array.from(trimmed);
  if (chars.length === 0) {
    return '';
  }
  if (chars.length === 1) {
    return '*';
  }
  if (chars.length === 2) {
    return `${chars[0] ?? ''}*`;
  }
  const first = chars[0] ?? '';
  const last = chars[chars.length - 1] ?? '';
  return `${first}${'*'.repeat(chars.length - 2)}${last}`;
}

/**
 * Mask secret keeping only last 4 characters: "****abcd"
 */
export function maskSecretTail(secret: string | null | undefined): string | null {
  if (!secret) {
    return null;
  }
  const trimmed = secret.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length <= 4) {
    return '****';
  }
  return `****${trimmed.slice(-4)}`;
}

/**
 * Scrub PII and secrets from arbitrary text before logging or sending to LLM.
 * - Taiwan mobile phone -> [PHONE_REDACTED]
 * - Taiwan National ID -> [ID_REDACTED]
 * - Email / Bearer / JWT / API keys / LINE user ID -> [REDACTED]
 */
export function redactPII(text: string): string {
  if (!text) {
    return text;
  }
  return text
    .replace(BEARER_TOKEN_REGEX, 'Bearer [REDACTED]')
    .replace(SECRET_TOKEN_REGEX, '[REDACTED]')
    .replace(EMAIL_IN_TEXT_REGEX, '[REDACTED]')
    .replace(LINE_USER_ID_REGEX, '[REDACTED]')
    .replace(TW_PHONE_IN_TEXT_REGEX, '[PHONE_REDACTED]')
    .replace(TW_NATIONAL_ID_REGEX, '[ID_REDACTED]');
}

/**
 * Recursively redact sensitive keys and PII strings inside arbitrary objects/arrays.
 */
export function redactObject(value: unknown, depth: number = 0): unknown {
  if (depth > 8) {
    return '[TRUNCATED]';
  }
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    return redactPII(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactObject(item, depth + 1));
  }
  if (typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        result[key] = '[REDACTED]';
      } else {
        result[key] = redactObject(val, depth + 1);
      }
    }
    return result;
  }
  return '[UNSERIALIZABLE]';
}
