import crypto from 'node:crypto';
import { AppError } from '@/lib/http/response';

const AES_ALGORITHM = 'aes-256-gcm';
const IV_BYTE_LENGTH = 12; // 96-bit IV for GCM
const AUTH_TAG_BYTE_LENGTH = 16; // 128-bit Auth Tag
const KEY_BYTE_LENGTH = 32; // 256-bit key
const CURRENT_KEY_VERSION = 'v1';

declare global {
  // eslint-disable-next-line no-var
  var __bookmateDevEncryptionKey: Buffer | undefined;
  // eslint-disable-next-line no-var
  var __bookmateDevLogSalt: string | undefined;
}

function decodeEncryptionKey(raw: string): Buffer {
  const trimmed = raw.trim();
  // Support 64-char hex or base64 encoding of 32 bytes
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const b64 = Buffer.from(trimmed, 'base64');
  if (b64.length === KEY_BYTE_LENGTH) {
    return b64;
  }
  throw new AppError(
    'INTERNAL_SERVER_ERROR',
    500,
    '加密金鑰格式無效，必須為 32-byte Base64 或 64 字元 Hex。',
  );
}

/**
 * Resolve 32-byte AES-256-GCM master encryption key from env.
 * Fail-fast in production if CREDENTIAL_ENCRYPTION_KEY is missing.
 */
export function getMasterEncryptionKey(): Buffer {
  const envKey = process.env.CREDENTIAL_ENCRYPTION_KEY;
  if (envKey && envKey.trim().length > 0) {
    return decodeEncryptionKey(envKey);
  }
  if (process.env.NODE_ENV === 'production') {
    throw new AppError(
      'INTERNAL_SERVER_ERROR',
      500,
      '系統缺少必要的 CREDENTIAL_ENCRYPTION_KEY 環境變數。',
    );
  }
  if (!globalThis.__bookmateDevEncryptionKey) {
    // Non-production ephemeral process key (never hardcoded)
    globalThis.__bookmateDevEncryptionKey = crypto.randomBytes(KEY_BYTE_LENGTH);
  }
  return globalThis.__bookmateDevEncryptionKey;
}

/**
 * Encrypt plaintext using AES-256-GCM with 96-bit CSPRNG IV and optional AAD (e.g. `${tenantId}:${fieldName}`).
 * Output format: `v1:<base64(iv)>:<base64(authTag)>:<base64(ciphertext)>`
 */
export function encryptField(plaintext: string, aad?: string): string {
  const key = getMasterEncryptionKey();
  const iv = crypto.randomBytes(IV_BYTE_LENGTH);
  const cipher = crypto.createCipheriv(AES_ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_BYTE_LENGTH,
  });

  if (aad !== undefined && aad.length > 0) {
    cipher.setAAD(Buffer.from(aad, 'utf8'));
  }

  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return [
    CURRENT_KEY_VERSION,
    iv.toString('base64'),
    authTag.toString('base64'),
    encrypted.toString('base64'),
  ].join(':');
}

/**
 * Decrypt AES-256-GCM ciphertext produced by `encryptField`.
 * Throws AppError if format, auth tag, or AAD verification fails.
 */
export function decryptField(ciphertextEnvelope: string, aad?: string): string {
  const parts = ciphertextEnvelope.split(':');
  if (parts.length !== 4) {
    throw new AppError('INTERNAL_SERVER_ERROR', 500, '加密欄位格式損毀。');
  }
  const [version, ivB64, authTagB64, dataB64] = parts;
  if (
    version !== CURRENT_KEY_VERSION ||
    !ivB64 ||
    !authTagB64 ||
    dataB64 === undefined
  ) {
    throw new AppError('INTERNAL_SERVER_ERROR', 500, '不支援的加密版本或欄位格式。');
  }

  const key = getMasterEncryptionKey();
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(authTagB64, 'base64');
  const encrypted = Buffer.from(dataB64, 'base64');

  if (iv.length !== IV_BYTE_LENGTH || authTag.length !== AUTH_TAG_BYTE_LENGTH) {
    throw new AppError('INTERNAL_SERVER_ERROR', 500, '加密向量或驗證標籤長度異常。');
  }

  try {
    const decipher = crypto.createDecipheriv(AES_ALGORITHM, key, iv, {
      authTagLength: AUTH_TAG_BYTE_LENGTH,
    });
    if (aad !== undefined && aad.length > 0) {
      decipher.setAAD(Buffer.from(aad, 'utf8'));
    }
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([
      decipher.update(encrypted),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    throw new AppError('INTERNAL_SERVER_ERROR', 500, '欄位解密驗證失敗。');
  }
}

/**
 * Constant-time string comparison using crypto.timingSafeEqual.
 */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * One-way truncated SHA-256 hash of LINE user ID for safe log correlation (SDD_SECURITY.md §3.2).
 */
export function hashLineUserId(lineUserId: string): string {
  let salt = process.env.LOG_HASH_SALT ?? process.env.LOG_PII_SALT;
  if (!salt) {
    if (!globalThis.__bookmateDevLogSalt) {
      globalThis.__bookmateDevLogSalt = crypto.randomBytes(16).toString('hex');
    }
    salt = globalThis.__bookmateDevLogSalt;
  }
  return crypto
    .createHash('sha256')
    .update(`${lineUserId}:${salt}`, 'utf8')
    .digest('hex')
    .slice(0, 12);
}
