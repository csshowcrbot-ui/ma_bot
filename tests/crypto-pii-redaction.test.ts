import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEMO_OWNER_USER_ID,
  DEMO_TENANT_ID,
  resetMemoryRepository,
} from '@/lib/db';
import { decryptField, encryptField } from '@/lib/security/crypto';
import { redactObject, redactPII } from '@/lib/security/pii';
import { logStructured, setLogSink } from '@/lib/security/logger';
import { signMemoryJwt } from '@/lib/security/auth';
import {
  handleCustomerTextMessage,
  type LlmGenerateRequest,
  type LlmProvider,
} from '@/lib/ai/orchestrator';
import {
  GET as getLineConfig,
  PUT as putLineConfig,
} from '@/app/api/merchant/line-config/route';

describe('SEC-05 & SEC-06: AES-256-GCM Encryption, Secret Masking & PII Redaction', () => {
  beforeEach(() => {
    process.env.STORAGE_MODE = 'memory';
    process.env.AUTH_JWT_SECRET = 'qa-test-jwt-secret-key-at-least-32-chars!!';
    process.env.CREDENTIAL_ENCRYPTION_KEY = crypto
      .randomBytes(32)
      .toString('hex');
    resetMemoryRepository({ seedDemoData: true });
  });

  afterEach(() => {
    setLogSink(null);
    vi.restoreAllMocks();
  });

  describe('SEC-05: AES-256-GCM Field Encryption with AAD', () => {
    it('produces distinct IV/ciphertext on repeated encryption, follows v1:<iv>:<tag>:<ct>, and rejects tampered AAD or ciphertext', () => {
      const plaintext = 'super_secret_channel_token_9988776655';
      const aad = `${DEMO_TENANT_ID}:channel_access_token`;

      const enc1 = encryptField(plaintext, aad);
      const enc2 = encryptField(plaintext, aad);

      expect(enc1).toMatch(/^v1:[^:]+:[^:]+:[^:]+$/);
      expect(enc2).toMatch(/^v1:[^:]+:[^:]+:[^:]+$/);

      const parts1 = enc1.split(':');
      const parts2 = enc2.split(':');
      expect(parts1[1]).not.toBe(parts2[1]); // distinct 96-bit IVs
      expect(enc1).not.toBe(enc2);
      expect(enc1).not.toContain(plaintext);

      // Valid decrypt
      expect(decryptField(enc1, aad)).toBe(plaintext);
      expect(decryptField(enc2, aad)).toBe(plaintext);

      // Tampered AAD must fail
      expect(() =>
        decryptField(enc1, 'other-tenant:channel_access_token'),
      ).toThrow();
      expect(() => decryptField(enc1)).toThrow();

      // Tampered ciphertext must fail
      const ctBuf = Buffer.from(parts1[3]!, 'base64');
      ctBuf[0] = (ctBuf[0]! ^ 0xff) & 0xff;
      const tamperedCipher = [
        parts1[0],
        parts1[1],
        parts1[2],
        ctBuf.toString('base64'),
      ].join(':');
      expect(() => decryptField(tamperedCipher, aad)).toThrow();
    });

    it('stores only ciphertext in DB and returns only last-4-char mask on PUT/GET /api/merchant/line-config', async () => {
      const repo = resetMemoryRepository({ seedDemoData: true });
      const jwt = signMemoryJwt({
        sub: DEMO_OWNER_USER_ID,
        app_metadata: { tenant_id: DEMO_TENANT_ID, role: 'MERCHANT_OWNER' },
      });

      const rawSecret = 'my_plain_line_channel_secret_1234567890';
      const rawToken = 'my_plain_line_channel_access_token_xyz7a9f';

      const putRes = await putLineConfig(
        new Request('http://localhost/api/merchant/line-config', {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${jwt}`,
          },
          body: JSON.stringify({
            channelId: '2009876543',
            channelSecret: rawSecret,
            channelAccessToken: rawToken,
            liffId: '2009876543-LiffTest',
          }),
        }),
      );
      expect(putRes.status).toBe(200);
      const putRawText = await putRes.text();
      expect(putRawText).not.toContain(rawSecret);
      expect(putRawText).not.toContain(rawToken);
      const putJson = JSON.parse(putRawText) as {
        data: { configured: boolean; tokenMasked: string };
      };
      expect(putJson.data.configured).toBe(true);
      expect(putJson.data.tokenMasked).toBe('****7a9f');

      // Check stored DB record is strictly encrypted
      const stored = await repo.getLineConfig(DEMO_TENANT_ID);
      expect(stored).not.toBeNull();
      expect(stored!.channelSecretEncrypted).toMatch(/^v1:[^:]+:[^:]+:[^:]+$/);
      expect(stored!.channelAccessTokenEncrypted).toMatch(
        /^v1:[^:]+:[^:]+:[^:]+$/,
      );
      expect(stored!.channelSecretEncrypted).not.toContain(rawSecret);
      expect(stored!.channelAccessTokenEncrypted).not.toContain(rawToken);

      // Check GET response contains no plaintext secrets
      const getRes = await getLineConfig(
        new Request('http://localhost/api/merchant/line-config', {
          headers: { Authorization: `Bearer ${jwt}` },
        }),
      );
      expect(getRes.status).toBe(200);
      const getRawText = await getRes.text();
      expect(getRawText).not.toContain(rawSecret);
      expect(getRawText).not.toContain(rawToken);
      const getJson = JSON.parse(getRawText) as {
        data: { secretConfigured: boolean; tokenMasked: string };
      };
      expect(getJson.data.secretConfigured).toBe(true);
      expect(getJson.data.tokenMasked).toBe('****7a9f');
    });
  });

  describe('SEC-06: PII Redaction across Utilities, Structured Logs & AI Orchestrator', () => {
    it('redacts Taiwan phone numbers in redactPII, redactObject, and logStructured', () => {
      const sample = '你好，我的電話是 0912345678，備用 +886-987-654-321';
      const redacted = redactPII(sample);
      expect(redacted).not.toContain('0912345678');
      expect(redacted).not.toContain('987-654-321');
      expect(redacted).toContain('[PHONE_REDACTED]');

      const objRedacted = redactObject({
        phone: '0912345678',
        note: '聯絡 0912345678 確認',
        nested: { channelSecret: 'secret_value_12345' },
      }) as {
        phone: string;
        note: string;
        nested: { channelSecret: string };
      };
      expect(objRedacted.phone).toBe('[REDACTED]');
      expect(objRedacted.note).toBe('聯絡 [PHONE_REDACTED] 確認');
      expect(objRedacted.nested.channelSecret).toBe('[REDACTED]');

      const capturedLogs: string[] = [];
      setLogSink((jsonLine) => {
        capturedLogs.push(jsonLine);
      });

      logStructured({
        level: 'INFO',
        traceId: 'trace-pii-test',
        tenantId: DEMO_TENANT_ID,
        action: 'TEST_CUSTOMER_MSG',
        message: '客人留電話 0912345678',
        details: { rawMessage: '請打 0912345678', customerPhone: '0912345678' },
      });

      expect(capturedLogs.length).toBe(1);
      expect(capturedLogs[0]).not.toContain('0912345678');
      expect(capturedLogs[0]).toContain('[PHONE_REDACTED]');
    });

    it('scrubs 0912345678 from both logs and LLM payload in AI Orchestrator', async () => {
      const repo = resetMemoryRepository({ seedDemoData: true });
      const nowIso = new Date().toISOString();
      const customer = await repo.upsertCustomer({
        id: crypto.randomUUID(),
        tenantId: DEMO_TENANT_ID,
        lineUserId: 'U33333333333333333333333333333333',
        displayName: '測試客PII',
        phoneEncrypted: null,
        phoneMasked: null,
        notes: null,
        tags: [],
        humanTakeoverUntil: null,
        humanTakeoverReason: null,
        needsAttention: false,
        noShowCount: 0,
        lastMessagePreview: null,
        lastInteractionAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      });

      const capturedLogs: string[] = [];
      setLogSink((jsonLine) => {
        capturedLogs.push(jsonLine);
      });

      let capturedLlmRequest: LlmGenerateRequest | null = null;
      const mockLlm: LlmProvider = {
        async generate(req) {
          capturedLlmRequest = req;
          return {
            output: {
              intent: 'FAQ',
              replyText: '您好，已收到您的詢問，歡迎直接點擊下方預約卡片！',
              suggestedSlots: [],
              showLiffCard: true,
              recommendedServiceIds: [],
              recommendedDate: null,
              escalationReason: null,
            },
            tokenInput: 50,
            tokenOutput: 30,
          };
        },
      };

      const res = await handleCustomerTextMessage({
        tenantId: DEMO_TENANT_ID,
        customer,
        text: '我要預約明天做凝膠，手機是 0912345678 請聯絡我',
        replyToken: '',
        channelAccessToken: null,
        repo,
        llmProvider: mockLlm,
      });

      expect(res.outcome).toBe('AI_REPLIED');
      expect(capturedLlmRequest).not.toBeNull();
      expect(capturedLlmRequest!.userMessage).not.toContain('0912345678');
      expect(capturedLlmRequest!.userMessage).toContain('[PHONE_REDACTED]');

      // Verify persisted conversation log also has zero plaintext phone
      const convLogs = await repo.listRecentConversationLogs(
        DEMO_TENANT_ID,
        customer.id,
        10,
      );
      for (const log of convLogs) {
        expect(log.contentRedacted).not.toContain('0912345678');
      }

      // Verify structured logs emitted during execution contain zero plaintext phone
      for (const line of capturedLogs) {
        expect(line).not.toContain('0912345678');
      }
    });
  });
});
