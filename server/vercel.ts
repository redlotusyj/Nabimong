import type { IncomingMessage, ServerResponse } from 'node:http';
import { createAnalytics } from './analytics.ts';
import { createApi, sendError, type Handler } from './app.ts';
import { connectPostgres } from './db.ts';
import { createGoogle } from './google.ts';
import { createMailer } from './mail.ts';

const REQUIRED = ['DATABASE_URL', 'SMTP_USER', 'SMTP_PASS'];
let handler: Handler | undefined;

// Vercel 함수의 시작점. DB 연결은 함수가 살아 있는 동안 다시 쓴다.
export default async function vercel(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const missing = REQUIRED.filter((name) => !process.env[name]);
  if (missing.length) {
    console.error('환경 변수가 없습니다:', missing.join(', '));
    return sendError(res, 503, `서버 설정이 아직 끝나지 않았어요. (${missing.join(', ')})`);
  }
  try {
    handler ??= createApi({
      db: connectPostgres(process.env.DATABASE_URL!.trim(), process.env.DATABASE_CA),
      mailer: createMailer(),
      google: createGoogle(),
      analytics: createAnalytics(),
      secureCookie: true,
      trustProxy: true,
    });
  } catch {
    // 주소에는 비밀번호가 들어 있으므로 오류 내용을 그대로 남기지 않는다.
    console.error('DATABASE_URL 형식이 잘못됐습니다.');
    return sendError(res, 503, '서버 설정이 아직 끝나지 않았어요. (DATABASE_URL 형식)');
  }
  return handler(req, res);
}
