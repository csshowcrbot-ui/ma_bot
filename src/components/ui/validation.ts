import { VALIDATION_CONSTANTS } from "@contracts/api";

export interface ValidationResult<T = string> {
  readonly valid: boolean;
  readonly normalized: T;
  readonly error: string | null;
}

export interface PasswordValidationResult {
  readonly valid: boolean;
  readonly error: string | null;
}

export interface NoteValidationResult {
  readonly valid: boolean;
  readonly normalized: string;
  readonly length: number;
  readonly maxLength: number;
  readonly error: string | null;
}

/**
 * Normalizes Taiwan mobile numbers:
 * - Strips spaces, hyphens, parentheses, and dots
 * - Converts +8869XXXXXXXX / +88609XXXXXXXX / 8869XXXXXXXX / 88609XXXXXXXX -> 09XXXXXXXX
 */
export function normalizeTwPhone(raw: string): string {
  const stripped = raw.replace(/[\s\-().]/g, "");
  if (stripped.startsWith("+8860")) {
    return `0${stripped.slice(5)}`;
  }
  if (stripped.startsWith("+886")) {
    return `0${stripped.slice(4)}`;
  }
  if (stripped.startsWith("8860") && stripped.length === 13) {
    return `0${stripped.slice(4)}`;
  }
  if (stripped.startsWith("886") && stripped.length === 12) {
    return `0${stripped.slice(3)}`;
  }
  return stripped;
}

export function validateTwPhone(
  raw: string,
  required = true,
): ValidationResult {
  const normalized = normalizeTwPhone(raw);
  if (normalized.length === 0) {
    if (!required) {
      return { valid: true, normalized: "", error: null };
    }
    return {
      valid: false,
      normalized,
      error: "請輸入正確的 10 碼台灣手機號碼（例：0912345678）",
    };
  }

  if (!VALIDATION_CONSTANTS.TW_PHONE_REGEX.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: "請輸入正確的 10 碼台灣手機號碼（例：0912345678）",
    };
  }

  return { valid: true, normalized, error: null };
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateEmail(raw: string): ValidationResult {
  const normalized = normalizeEmail(raw);
  if (!normalized || !VALIDATION_CONSTANTS.EMAIL_REGEX.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: "請輸入有效的電子郵件格式",
    };
  }
  return { valid: true, normalized, error: null };
}

/**
 * ADR-004 password policy: 10-64 characters, at least 1 letter + 1 digit, no whitespace.
 * Does NOT trim password input.
 */
export function validatePassword(raw: string): PasswordValidationResult {
  if (/\s/.test(raw)) {
    return {
      valid: false,
      error: "密碼不可包含空白字元",
    };
  }

  if (
    raw.length < VALIDATION_CONSTANTS.PASSWORD_MIN_LENGTH ||
    raw.length > VALIDATION_CONSTANTS.PASSWORD_MAX_LENGTH ||
    !VALIDATION_CONSTANTS.PASSWORD_REGEX.test(raw)
  ) {
    return {
      valid: false,
      error: `密碼需為 ${VALIDATION_CONSTANTS.PASSWORD_MIN_LENGTH}–${VALIDATION_CONSTANTS.PASSWORD_MAX_LENGTH} 碼，並包含英文與數字`,
    };
  }

  return { valid: true, error: null };
}

export function validateConfirmPassword(
  password: string,
  confirmPassword: string,
): PasswordValidationResult {
  if (!confirmPassword) {
    return { valid: false, error: "請再次輸入密碼" };
  }
  if (password !== confirmPassword) {
    return { valid: false, error: "兩次輸入的密碼不一致，請重新確認" };
  }
  return { valid: true, error: null };
}

export function validateTenantName(raw: string): ValidationResult {
  const normalized = raw.trim();
  if (
    normalized.length < VALIDATION_CONSTANTS.TENANT_NAME_MIN_LENGTH ||
    normalized.length > VALIDATION_CONSTANTS.TENANT_NAME_MAX_LENGTH
  ) {
    return {
      valid: false,
      normalized,
      error: `請輸入 ${VALIDATION_CONSTANTS.TENANT_NAME_MIN_LENGTH} 至 ${VALIDATION_CONSTANTS.TENANT_NAME_MAX_LENGTH} 字的工作室名稱`,
    };
  }
  return { valid: true, normalized, error: null };
}

export function validateDisplayName(raw: string): ValidationResult {
  const normalized = raw.trim();
  if (
    normalized.length < VALIDATION_CONSTANTS.DISPLAY_NAME_MIN_LENGTH ||
    normalized.length > VALIDATION_CONSTANTS.DISPLAY_NAME_MAX_LENGTH
  ) {
    return {
      valid: false,
      normalized,
      error: `請輸入您的稱呼（限 ${VALIDATION_CONSTANTS.DISPLAY_NAME_MAX_LENGTH} 字以內）`,
    };
  }
  return { valid: true, normalized, error: null };
}

export function validateCustomerNote(raw: string): NoteValidationResult {
  const maxLength = VALIDATION_CONSTANTS.CUSTOMER_NOTE_MAX_LENGTH;
  const normalized = raw.trim();
  const length = raw.length;

  if (length > maxLength) {
    return {
      valid: false,
      normalized,
      length,
      maxLength,
      error: `備註內容請勿超過 ${maxLength} 字`,
    };
  }

  return {
    valid: true,
    normalized,
    length,
    maxLength,
    error: null,
  };
}

export function formatTwd(amount: number): string {
  return `NT$${Math.round(amount).toLocaleString("en-US")}`;
}

export function generateUuidV4(): string {
  if (
    typeof globalThis.crypto !== "undefined" &&
    typeof globalThis.crypto.randomUUID === "function"
  ) {
    return globalThis.crypto.randomUUID();
  }

  const bytes = new Uint8Array(16);
  if (
    typeof globalThis.crypto !== "undefined" &&
    typeof globalThis.crypto.getRandomValues === "function"
  ) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }

  // RFC 4122 version 4
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
