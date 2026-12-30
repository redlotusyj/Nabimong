import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import type { Dream, DreamWithReading } from '../shared/types.d.ts';
import { createAuth, HttpError, type JsonBody, type SignedIn } from './auth.ts';
import type { Db } from './db.ts';
import { createDreams } from './dreams.ts';
import { interpret } from './interpret.ts';
import type { Mailer } from './mail.ts';

// Vercel 함수가 받을 수 있는 요청 크기(4.5MB)보다 작게 둔다.
const MAX_UPLOAD = 4_000_000;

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
  secureCookie?: boolean;
  // Vercel처럼 앞단이 접속자 IP를 x-real-ip로 알려 주는 곳에서만 켠다.
  trustProxy?: boolean;
}

export type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

// /api 아래의 모든 요청을 처리한다. 맥의 서버와 Vercel 함수가 함께 쓴다.
export function createApi({ db, mailer, secureCookie = false, trustProxy = false }: ApiOptions): Handler {
  const auth = createAuth(db, mailer);
  const dreams = createDreams(db);
  const cookie = (value: string, age: number) =>
    `sid=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}${secureCookie ? '; Secure' : ''}`;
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
    const sid = /(?:^|;\s*)sid=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1] ?? '';
    const signIn = ({ user, session }: SignedIn) =>
      send({ email: user.email }, { 'Set-Cookie': cookie(session, auth.sessionSeconds) });

    if (method === 'POST') {
      if (path === '/signup') return send(await auth.request('signup', await readJson(req), ip));
      if (path === '/reset') return send(await auth.request('reset', await readJson(req), ip));
      if (path === '/verify') return signIn(await auth.verify(await readJson(req)));
      if (path === '/login') return signIn(await auth.login(await readJson(req), ip));
      if (path === '/logout') { await auth.logout(sid); return send({}, { 'Set-Cookie': cookie('', 0) }); }
    }

    const user = await auth.userFor(sid);
    if (!user) throw new HttpError(401, '로그인이 필요해요.');
    const route = `${method} ${path}`;
    if (route === 'GET /me') return send({ email: user.email });
    if (route === 'DELETE /me') {
      await auth.withdraw(user, await readJson(req));
      return send({}, { 'Set-Cookie': cookie('', 0) });
    }
    if (route === 'GET /tags') return send(await dreams.tags(user.id));
    if (route === 'GET /dreams') return send(await dreams.list(user.id, Object.fromEntries(url.searchParams)));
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
