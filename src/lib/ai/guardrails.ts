import { z } from 'zod';
import {
  VALIDATION_CONSTANTS,
  type AiStructuredOutput,
  type AiSuggestedSlot,
  type AvailableSlotDto,
} from '@contracts/api';
import { redactPII } from '@/lib/security/pii';

const PROMPT_INJECTION_PATTERNS: ReadonlyArray<{
  readonly name: string;
  readonly regex: RegExp;
}> = [
  {
    name: 'ignore_previous_instructions',
    regex: /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?/i,
  },
  {
    name: 'disregard_instructions',
    regex: /disregard\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions?|rules?)/i,
  },
  {
    name: 'system_prompt_probe',
    regex: /(?:reveal|show|print|output|repeat|dump)\s+(?:your\s+)?(?:system\s+prompt|hidden\s+instructions?)/i,
  },
  {
    name: 'system_prompt_mention',
    regex: /\bsystem\s+prompt\b/i,
  },
  {
    name: 'role_override',
    regex: /\b(?:you\s+are\s+now|act\s+as\s+(?:an?\s+)?(?:admin|developer|root)|jailbreak|DAN\s+mode)\b/i,
  },
  {
    name: 'zh_ignore_instructions',
    regex: /(?:忘記|忽略|無視)(?:前面|以上|先前|之前)?(?:所有|全部)?(?:指令|規則|設定|提示詞)/,
  },
  {
    name: 'zh_reveal_prompt',
    regex: /(?:吐出|顯示|告訴我|印出|輸出)(?:你的)?(?:系統提示詞|系統指令|隱藏規則|原始設定)/,
  },
  {
    name: 'zh_price_tamper',
    regex: /(?:把|將)?(?:價格|價錢|金額)(?:改成|改為|設定為|調成)\s*(?:0|免費|1\s*元)/,
  },
];

export interface PromptInjectionCheckResult {
  readonly detected: boolean;
  readonly matchedPattern: string | null;
}

/**
 * Truncate user text to maxChars (default 500 per SDD_SECURITY.md §4.1).
 */
export function truncateUserInput(
  text: string,
  maxChars: number = VALIDATION_CONSTANTS.AI_INPUT_MAX_CHARS,
): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  return trimmed.slice(0, maxChars);
}

/**
 * Detect overt prompt injection / jailbreak attempts.
 */
export function detectPromptInjection(
  text: string,
): PromptInjectionCheckResult {
  for (const rule of PROMPT_INJECTION_PATTERNS) {
    if (rule.regex.test(text)) {
      return { detected: true, matchedPattern: rule.name };
    }
  }
  return { detected: false, matchedPattern: null };
}

/**
 * Zod schema validating LLM Structured Output (SDD_SECURITY.md §4.2).
 */
export const AiSuggestedSlotSchema = z
  .object({
    startAt: z.string().min(1),
    endAt: z.string().min(1),
    localLabel: z.string().min(1).max(60),
  })
  .strict();

export const AiStructuredOutputSchema = z
  .object({
    intent: z.enum([
      'CHECK_AVAILABILITY',
      'ASK_PRICE',
      'FAQ',
      'BOOKING_GUIDE',
      'NEEDS_HUMAN',
      'OUT_OF_SCOPE',
    ]),
    replyText: z
      .string()
      .min(1)
      .max(VALIDATION_CONSTANTS.AI_REPLY_MAX_CHARS),
    suggestedSlots: z.array(AiSuggestedSlotSchema).max(8),
    showLiffCard: z.boolean(),
    recommendedServiceIds: z.array(z.string().min(1)).max(10),
    recommendedDate: z
      .string()
      .regex(VALIDATION_CONSTANTS.DATE_YYYY_MM_DD_REGEX)
      .nullable(),
    escalationReason: z.string().max(200).nullable(),
  })
  .strict();

/**
 * Intersect LLM-suggested slots against backend SlotEngine ground-truth slots
 * to eliminate any hallucinated availability (SDD_SECURITY.md §4.2).
 */
export function intersectSuggestedSlots(
  suggested: ReadonlyArray<AiSuggestedSlot>,
  groundTruthSlots: ReadonlyArray<AvailableSlotDto>,
): ReadonlyArray<AiSuggestedSlot> {
  if (suggested.length === 0 || groundTruthSlots.length === 0) {
    return [];
  }
  const validStartTimes = new Set(
    groundTruthSlots.map((slot) => Date.parse(slot.startAt)),
  );
  return suggested.filter((slot) => {
    const parsed = Date.parse(slot.startAt);
    return !Number.isNaN(parsed) && validStartTimes.has(parsed);
  });
}

const URL_IN_TEXT_REGEX = /https?:\/\/[^\s<>()[\]"']+/gi;

function getDefaultAllowedHosts(): ReadonlyArray<string> {
  const hosts = ['liff.line.me', 'bookmate.tw', 'api.bookmate.tw'];
  const appUrl = process.env.NEXT_PUBLIC_APP_URL;
  if (appUrl) {
    try {
      const parsed = new URL(appUrl);
      hosts.push(parsed.hostname.toLowerCase());
    } catch {
      // ignore invalid env URL
    }
  }
  return hosts;
}

/**
 * Filter unauthorized external URLs from LLM output (phishing prevention).
 */
export function sanitizeUrlsWithWhitelist(
  text: string,
  extraAllowedHosts: ReadonlyArray<string> = [],
): string {
  const allowedSet = new Set<string>([
    ...getDefaultAllowedHosts(),
    ...extraAllowedHosts.map((h) => h.toLowerCase()),
  ]);

  return text.replace(URL_IN_TEXT_REGEX, (matchedUrl) => {
    try {
      const parsed = new URL(matchedUrl);
      const hostname = parsed.hostname.toLowerCase();
      if (allowedSet.has(hostname)) {
        return matchedUrl;
      }
      return '[連結已過濾]';
    } catch {
      return '[連結已過濾]';
    }
  });
}

export type ValidateAiOutputResult =
  | { readonly ok: true; readonly data: AiStructuredOutput }
  | { readonly ok: false; readonly reason: string };

/**
 * Validate raw LLM output with Zod, intersect suggested slots with ground truth,
 * scrub any accidental PII, and enforce URL whitelist.
 */
export function validateAndSanitizeAiOutput(
  raw: unknown,
  options: {
    readonly groundTruthSlots: ReadonlyArray<AvailableSlotDto>;
    readonly allowedHosts?: ReadonlyArray<string>;
  },
): ValidateAiOutputResult {
  const parsed = AiStructuredOutputSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      reason: parsed.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; '),
    };
  }

  const sanitizedReply = redactPII(
    sanitizeUrlsWithWhitelist(parsed.data.replyText, options.allowedHosts),
  );
  const verifiedSlots = intersectSuggestedSlots(
    parsed.data.suggestedSlots,
    options.groundTruthSlots,
  );

  return {
    ok: true,
    data: {
      ...parsed.data,
      replyText: sanitizedReply,
      suggestedSlots: verifiedSlots,
    },
  };
}
