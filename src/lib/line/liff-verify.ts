import { AppError } from '@/lib/http/response';

const LINE_VERIFY_ENDPOINT = 'https://api.line.me/oauth2/v2.1/verify';

export interface VerifiedLiffIdentity {
  readonly lineUserId: string; // LINE OIDC `sub`
  readonly displayName: string | null;
  readonly pictureUrl: string | null;
  readonly exp: number;
}

interface LineVerifyApiResponse {
  readonly iss?: unknown;
  readonly sub?: unknown;
  readonly aud?: unknown;
  readonly exp?: unknown;
  readonly name?: unknown;
  readonly picture?: unknown;
}

/**
 * Verify LINE LIFF OpenID Connect `idToken` against LINE Verify API (SEC-04).
 * Never trust frontend-supplied `lineUserId`; only trust verified `sub`.
 */
export async function verifyLiffIdToken(
  idToken: string | null | undefined,
  expectedChannelId: string,
  fetchImpl: typeof fetch = fetch,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<VerifiedLiffIdentity> {
  if (!idToken || idToken.trim().length === 0) {
    throw new AppError('UNAUTHORIZED', 401, '缺少 LIFF 身份驗證憑證，請重新開啟預約頁。');
  }

  if (!expectedChannelId || expectedChannelId.trim().length === 0) {
    throw new AppError('UNAUTHORIZED', 401, '店家尚未完成 LINE Channel 設定。');
  }

  const formBody = new URLSearchParams({
    id_token: idToken.trim(),
    client_id: expectedChannelId.trim(),
  });

  let response: Response;
  try {
    response = await fetchImpl(LINE_VERIFY_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: formBody.toString(),
    });
  } catch {
    throw new AppError(
      'UPSTREAM_SERVICE_ERROR',
      502,
      '無法連線至 LINE 身份驗證伺服器，請稍後再試。',
    );
  }

  if (!response.ok) {
    throw new AppError(
      'UNAUTHORIZED',
      401,
      'LIFF 身份驗證失敗或憑證已過期，請重新登入。',
    );
  }

  let data: LineVerifyApiResponse;
  try {
    data = (await response.json()) as LineVerifyApiResponse;
  } catch {
    throw new AppError('UNAUTHORIZED', 401, 'LINE 身份驗證回應格式異常。');
  }

  if (typeof data.sub !== 'string' || data.sub.trim().length === 0) {
    throw new AppError('UNAUTHORIZED', 401, 'LINE 身份驗證缺少使用者識別碼。');
  }

  if (typeof data.aud !== 'string' || data.aud !== expectedChannelId.trim()) {
    throw new AppError('UNAUTHORIZED', 401, 'LIFF 憑證對象（aud）與店家設定不符。');
  }

  if (typeof data.exp !== 'number' || data.exp <= nowSec) {
    throw new AppError('UNAUTHORIZED', 401, 'LIFF 憑證已過期，請重新登入。');
  }

  return {
    lineUserId: data.sub.trim(),
    displayName: typeof data.name === 'string' ? data.name : null,
    pictureUrl: typeof data.picture === 'string' ? data.picture : null,
    exp: data.exp,
  };
}
