import { createServer, type IncomingMessage, type OutgoingHttpHeaders, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import type { Dream, DreamWithReading } from '../shared/types.d.ts';
import { createAuth, HttpError, type JsonBody, type SignedIn } from './auth.ts';
import { openDb } from './db.ts';
import { createDreams } from './dreams.ts';
import { interpret } from './interpret.ts';
import type { Mailer } from './mail.ts';

const PUBLIC = join(import.meta.dirname, '../public');
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json',
};
const HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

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

export function createApp({ dataDir, mailer, secureCookie = false }: { dataDir: string; mailer: Mailer; secureCookie?: boolean }): Server {
  const db = openDb(dataDir);
  const auth = createAuth(db, mailer);
  const dreams = createDreams(db, dataDir);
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
    const ip = req.socket.remoteAddress ?? '';
    const sid = /(?:^|;\s*)sid=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1] ?? '';
    const signIn = ({ user, session }: SignedIn) =>
      send({ email: user.email }, { 'Set-Cookie': cookie(session, auth.sessionSeconds) });

    if (method === 'POST') {
      if (path === '/signup') return send(await auth.request('signup', await readJson(req), ip));
      if (path === '/reset') return send(await auth.request('reset', await readJson(req), ip));
      if (path === '/verify') return signIn(auth.verify(await readJson(req)));
      if (path === '/login') return signIn(await auth.login(await readJson(req), ip));
      if (path === '/logout') { auth.logout(sid); return send({}, { 'Set-Cookie': cookie('', 0) }); }
    }

    const user = auth.userFor(sid);
    if (!user) throw new HttpError(401, '로그인이 필요해요.');
    const route = `${method} ${path}`;
    if (route === 'GET /me') return send({ email: user.email });
    if (route === 'GET /tags') return send(dreams.tags(user.id));
    if (route === 'GET /dreams') return send(dreams.list(user.id, Object.fromEntries(url.searchParams)));
    if (route === 'POST /dreams') return send(withReading(dreams.save(user.id, null, await readJson(req))));
    if (route === 'POST /images') return send(dreams.addImage(user.id, await readBody(req, 8_000_000)));

    const image = /^\/images\/([\w-]+)$/.exec(path);
    if (image && method === 'GET') {
      const { mime, data } = dreams.readImage(user.id, image[1]);
      res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'private, max-age=31536000, immutable' });
      return res.end(data);
    }
    const id = Number(/^\/dreams\/(\d{1,15})$/.exec(path)?.[1]);
    if (id) {
      if (method === 'GET') return send(withReading(dreams.get(user.id, id)));
      if (method === 'PUT') return send(withReading(dreams.save(user.id, id, await readJson(req))));
      if (method === 'DELETE') { dreams.remove(user.id, id); return send({}); }
    }
    throw new HttpError(404, '없는 주소예요.');
  }

  async function staticFile(res: ServerResponse, pathname: string): Promise<void> {
    const name = pathname === '/' ? 'index.html' : pathname.slice(1);
    if (!/^[\w-]+\.\w+$/.test(name)) throw new HttpError(404, '없는 주소예요.');
    const data = await readFile(join(PUBLIC, name)).catch(() => { throw new HttpError(404, '없는 주소예요.'); });
    res.writeHead(200, { 'Content-Type': TYPES[extname(name)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  }

  const server = createServer(async (req, res) => {
    for (const [k, v] of Object.entries(HEADERS)) res.setHeader(k, v);
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname.startsWith('/api/')) await api(req, res, url);
      else await staticFile(res, url.pathname);
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      if (res.headersSent) return res.end();
      if (e instanceof HttpError && e.status === 413) res.setHeader('Connection', 'close');
      res.writeHead(e instanceof HttpError ? e.status : 500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: e instanceof HttpError ? e.message : '서버에 문제가 생겼어요.' }));
    }
  });
  server.on('close', () => db.close());
  return server;
}
