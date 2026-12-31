import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import type { Account, Dream, DreamWithReading, SignInOptions } from '../shared/types.d.ts';
import { createAuth, HttpError, newToken, type JsonBody, type SignedIn } from './auth.ts';
import type { Db } from './db.ts';
import { createDreams } from './dreams.ts';
import type { Google } from './google.ts';
import { frequent, interpret } from './interpret.ts';
import type { Mailer } from './mail.ts';

// Vercel 함수가 받을 수 있는 요청 크기(4.5MB)보다 작게 둔다.
const MAX_UPLOAD = 4_000_000;
const LINK = 'link-';

async function readBody(req: IncomingMessage, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw new HttpError(413, '파일이 너무 커요.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage): Promise<JsonBody> {
  try {
    const value: unknown = JSON.parse((await readBody(req, 200_000)).toString());
    if (value && typeof value === 'object') return value as JsonBody;
  } catch (e) {
    if (e instanceof HttpError) throw e;
  }
  throw new HttpError(400, '요청 형식이 잘못됐어요.');
}

export interface ApiOptions {
  db: Db;
  mailer: Mailer;
  // 없으면 Google 로그인 버튼을 보이지 않는다.
  google?: Google | null;
  // 측정 ID. null이면 방문 통계를 묻지도 모으지도 않는다.
  analytics?: () => string | null;
  secureCookie?: boolean;
  // Vercel처럼 앞단이 접속자 IP를 x-real-ip로 알려 주는 곳에서만 켠다.
  trustProxy?: boolean;
}

export type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

// /api 아래의 모든 요청을 처리한다. 맥의 서버와 Vercel 함수가 함께 쓴다.
export function createApi({ db, mailer, google = null, analytics = () => null, secureCookie = false, trustProxy = false }: ApiOptions): Handler {
  const auth = createAuth(db, mailer);
  const dreams = createDreams(db);
  const cookie = (value: string, age: number, name = 'sid') =>
    `${name}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}${secureCookie ? '; Secure' : ''}`;
  const withReading = (dream: Dream): DreamWithReading => ({ ...dream, interpretations: interpret(dream.content, dream.tags) });

  async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<unknown> {
    const { method } = req;
    const path = url.pathname.slice(4);
    const send = (value: unknown, headers: OutgoingHttpHeaders = {}) => {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
      res.end(JSON.stringify(value));
    };
    // 다른 사이트가 로그인 쿠키를 이용해 요청하는 것을 막는다(이 헤더는 같은 출처에서만 붙일 수 있음).
    if (method !== 'GET' && req.headers['x-dream-diary'] !== '1') throw new HttpError(403, '허용되지 않은 요청이에요.');
    const ip = String((trustProxy && req.headers['x-real-ip']) || req.socket.remoteAddress);
    const readCookie = (name: string) => new RegExp(`(?:^|;\\s*)${name}=([\\w-]+)`).exec(req.headers.cookie ?? '')?.[1] ?? '';
    const sid = readCookie('sid');
    const account = ({ email, hasPassword, hasGoogle }: Account): Account => ({ email, hasPassword, hasGoogle });
    const signIn = ({ user, session }: SignedIn) =>
      send(account(user), { 'Set-Cookie': [cookie(session, auth.sessionSeconds), cookie('', 0, 'joining')] });
    const redirect = (to: string, cookies: string[]) => {
      res.writeHead(302, { Location: to, 'Cache-Control': 'no-store', 'Set-Cookie': cookies });
      res.end();
    };

    if (method === 'GET' && path === '/options') return send({ google: Boolean(google), analytics: analytics() } satisfies SignInOptions);
    if (method === 'GET' && google && path.startsWith('/google')) {
      // Google에 등록한 주소와 다르면 Google이 거절하므로, 접속한 주소를 그대로 써도 된다.
      const redirectUri = `${secureCookie ? 'https' : 'http'}://${req.headers.host}/api/google/callback`;
      if (path === '/google') {
        // 설정에서 시작한 연결인지도 쿠키에 함께 둔다. state가 여기서 나오므로 중간에 바꿀 수 없다.
        const secret = (url.searchParams.has('link') ? LINK : '') + newToken();
        return redirect(google.startUrl(secret, redirectUri), [cookie(secret, 600, 'google')]);
      }
      if (path === '/google/callback') {
        const used = cookie('', 0, 'google');
        const secret = readCookie('google');
        const code = url.searchParams.get('code');
        const linking = secret.startsWith(LINK);
        const back = (result: string) => redirect(linking ? `/#/settings?google=${result}` : `/#/google/${result}`, [used]);
        // 이 브라우저에서 시작한 로그인이 아니면 받지 않는다.
        if (!code || !google.matches(secret, url.searchParams.get('state') ?? '')) {
          return back(url.searchParams.get('error') === 'access_denied' ? 'cancelled' : 'failed');
        }
        try {
          await auth.limit(`google-ip:${ip}`, 50, 900_000);
          const profile = await google.profile(code, secret, redirectUri);
          if (linking) {
            const user = await auth.userFor(sid);
            if (!user) return back('failed');
            await auth.linkGoogle(user, profile);
            return back('linked');
          }
          const result = await auth.google(profile);
          return 'token' in result
            ? redirect('/#/google/join', [used, cookie(result.token, 1800, 'joining')])
            : redirect('/#/write', [used, cookie(result.session, auth.sessionSeconds)]);
        } catch (e) {
          if (!(e instanceof HttpError)) console.error('Google 로그인 실패:', e instanceof Error ? e.message : e);
          return back(e instanceof HttpError && e.status === 409 ? 'taken' : 'failed');
        }
      }
    }
    if (method === 'GET' && path === '/join') return send(await auth.joining(readCookie('joining')));

    if (method === 'POST') {
      if (path === '/signup') return send(await auth.request('signup', await readJson(req), ip));
      if (path === '/reset') return send(await auth.request('reset', await readJson(req), ip));
      if (path === '/verify') { await auth.verify(await readJson(req)); return send({}); }
      if (path === '/finish') return signIn(await auth.finish(await readJson(req)));
      if (path === '/join') return signIn(await auth.join(readCookie('joining'), await readJson(req)));
      if (path === '/login') return signIn(await auth.login(await readJson(req), ip));
      if (path === '/logout') { await auth.logout(sid); return send({}, { 'Set-Cookie': cookie('', 0) }); }
    }

    const user = await auth.userFor(sid);
    if (!user) throw new HttpError(401, '로그인이 필요해요.');
    const route = `${method} ${path}`;
    if (route === 'GET /me') return send(account(user));
    if (route === 'DELETE /me') {
      await auth.withdraw(user, await readJson(req));
      return send({}, { 'Set-Cookie': cookie('', 0) });
    }
    if (route === 'DELETE /google') { await auth.unlinkGoogle(user); return send({}); }
    if (route === 'GET /tags') return send(await dreams.tags(user.id));
    if (route === 'GET /dreams') {
      // symbol: 이 해몽이 나온 꿈만. 글자가 아니라 해몽을 찾는 방식 그대로 고른다.
      const symbol = url.searchParams.get('symbol');
      const found = await dreams.list(user.id, Object.fromEntries(url.searchParams));
      return send(symbol ? found.filter((d) => interpret(d.content, d.tags).some((r) => r.id === symbol)) : found);
    }
    if (route === 'GET /frequent') return send(frequent(await dreams.list(user.id, {})));
    if (route === 'POST /dreams') return send(withReading(await dreams.save(user.id, null, await readJson(req))));
    if (route === 'POST /images') return send(await dreams.addImage(user.id, await readBody(req, MAX_UPLOAD)));

    const image = /^\/images\/([\w-]+)$/.exec(path);
    if (image && method === 'GET') {
      const { mime, data } = await dreams.readImage(user.id, image[1]);
      res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'private, max-age=31536000, immutable' });
      return res.end(data);
    }
    const id = Number(/^\/dreams\/(\d{1,9})$/.exec(path)?.[1]);
    if (id) {
      if (method === 'GET') return send(withReading(await dreams.get(user.id, id)));
      if (method === 'PUT') return send(withReading(await dreams.save(user.id, id, await readJson(req))));
      if (method === 'DELETE') { await dreams.remove(user.id, id); return send({}); }
    }
    throw new HttpError(404, '없는 주소예요.');
  }

  return async (req, res) => {
    try {
      await api(req, res, new URL(req.url ?? '/', 'http://localhost'));
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      if (res.headersSent) { res.end(); return; }
      if (e instanceof HttpError && e.status === 413) res.setHeader('Connection', 'close');
      sendError(res, e instanceof HttpError ? e.status : 500, e instanceof HttpError ? e.message : '서버에 문제가 생겼어요.');
    }
  };
}

export function sendError(res: ServerResponse, status: number, message: string): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ error: message }));
}
