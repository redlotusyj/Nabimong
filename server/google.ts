import { createHash } from 'node:crypto';

// Google 계정으로 로그인(OpenID Connect).
// https://developers.google.com/identity/openid-connect/openid-connect
export interface GoogleProfile {
  sub: string;
  email: string;
  // Gmail이나 회사 계정처럼 Google이 직접 관리하는 주소인지.
  managed: boolean;
}
export interface Google {
  // secret은 이 브라우저의 쿠키에만 두고, 주소에는 거기서 만든 값만 넣는다.
  startUrl(secret: string, redirectUri: string): string;
  matches(secret: string, state: string): boolean;
  profile(code: string, secret: string, redirectUri: string): Promise<GoogleProfile>;
}

const derive = (label: string, secret: string) => createHash('sha256').update(label + secret).digest('base64url');

export function createGoogle(env: NodeJS.ProcessEnv = process.env, request: typeof fetch = fetch): Google | null {
  const id = env.GOOGLE_CLIENT_ID?.trim();
  const key = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!id || !key) return null;
  return {
    startUrl: (secret, redirectUri) => `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
      client_id: id,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email',
      state: derive('state', secret),
      nonce: derive('nonce', secret),
      code_challenge: derive('', secret),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    })}`,
    matches: (secret, state) => secret !== '' && state === derive('state', secret),
    async profile(code, secret, redirectUri) {
      const res = await request('https://oauth2.googleapis.com/token', {
        method: 'POST',
        body: new URLSearchParams({
          code, client_id: id, client_secret: key, redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: secret,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      const reply = await res.json() as { id_token?: string; error?: string };
      if (!res.ok || !reply.id_token) throw new Error(`Google 토큰 요청 실패: ${res.status} ${reply.error ?? ''}`);
      // Google에서 암호화된 통신으로 직접 받은 토큰이라 서명 대신 내용만 확인한다.
      const claims = JSON.parse(Buffer.from(reply.id_token.split('.')[1] ?? '', 'base64url').toString()) as Record<string, unknown>;
      const { iss, aud, exp, nonce, sub, email } = claims;
      if ((iss !== 'https://accounts.google.com' && iss !== 'accounts.google.com') || aud !== id
        || !(Number(exp) * 1000 > Date.now()) || nonce !== derive('nonce', secret)
        || typeof sub !== 'string' || !sub || typeof email !== 'string' || String(claims.email_verified) !== 'true') {
        throw new Error('Google 토큰의 내용이 맞지 않음');
      }
      return { sub, email, managed: /@gmail\.com$/i.test(email) || typeof claims.hd === 'string' };
    },
  };
}
