import { createServer, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { createApi, sendError, type ApiOptions } from './app.ts';
import { SECURITY_HEADERS } from './headers.ts';

const PUBLIC = join(import.meta.dirname, '../public');
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
};

// 주소에 맞는 public 안의 파일 이름. 해몽 사전은 /dream/snake처럼 .html 없이 연다(Vercel에서는 build-vercel.ts의 routes가 같은 일을 한다).
export function staticName(pathname: string): string | null {
  if (pathname === '/') return 'index.html';
  if (/^\/dream\/?$/.test(pathname)) return 'dream/index.html';
  const entry = /^\/dream\/([\w-]+)$/.exec(pathname);
  if (entry) return `dream/${entry[1]}.html`;
  return /^\/[\w-]+\.\w+$/.test(pathname) ? pathname.slice(1) : null;
}

async function staticFile(res: ServerResponse, pathname: string): Promise<void> {
  const name = staticName(pathname);
  const data = name ? await readFile(join(PUBLIC, name)).catch(() => null) : null;
  if (!name || !data) return sendError(res, 404, '없는 주소예요.');
  res.writeHead(200, { 'Content-Type': TYPES[extname(name)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
  res.end(data);
}

// 화면 파일과 API를 한 번에 내주는 서버. Vercel에서는 화면 파일을 Vercel이 직접 내준다.
export function createLocalServer(options: ApiOptions): Server {
  const api = createApi(options);
  return createServer((req, res) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    const path = (req.url ?? '/').split('?')[0];
    void (path.startsWith('/api/') ? api(req, res) : staticFile(res, path));
  });
}
