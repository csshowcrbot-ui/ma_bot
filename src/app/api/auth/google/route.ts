import crypto from 'node:crypto';
import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const OAUTH_STATE_COOKIE_NAME = 'bookmate_oauth_state';
const OAUTH_STATE_TTL_SECONDS = 600; // 10 minutes
const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';

function resolvePublicOrigin(req: Request): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured && configured.length > 0) {
    return configured.replace(/\/$/, '');
  }
  return new URL(req.url).origin;
}

export async function GET(req: Request) {
  const publicOrigin = resolvePublicOrigin(req);
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();

  if (!clientId || !clientSecret) {
    return NextResponse.redirect(
      new URL('/login?oauth_error=not_configured', publicOrigin),
      302,
    );
  }

  const state = crypto.randomBytes(32).toString('base64url');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto
    .createHash('sha256')
    .update(codeVerifier, 'ascii')
    .digest('base64url');

  const redirectUri = `${publicOrigin}/api/auth/google/callback`;
  const authUrl = new URL(GOOGLE_AUTH_ENDPOINT);
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', 'openid email profile');
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('prompt', 'select_account');

  const encodedStatePayload = Buffer.from(
    JSON.stringify({ state, codeVerifier }),
    'utf8',
  ).toString('base64url');

  const res = NextResponse.redirect(authUrl.toString(), 302);
  res.cookies.set(OAUTH_STATE_COOKIE_NAME, encodedStatePayload, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: process.env.NODE_ENV === 'production',
    maxAge: OAUTH_STATE_TTL_SECONDS,
  });
  return res;
}
