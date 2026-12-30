import { join } from 'node:path';
import { networkInterfaces } from 'node:os';
import { openLocalDb } from './db-local.ts';
import { createGoogle } from './google.ts';
import { createLocalServer } from './local.ts';
import { createMailer } from './mail.ts';

const port = Number(process.env.PORT || 4477);
const host = process.env.HOST || '127.0.0.1';
const mailer = createMailer();
const dataDir = process.env.DATA_DIR || join(import.meta.dirname, '../data');
const db = await openLocalDb(join(dataDir, 'pg'));
const app = createLocalServer({
  db,
  mailer,
  google: createGoogle(),
  secureCookie: process.env.SECURE_COOKIE === '1',
});

app.listen(port, host, () => {
  console.log(`나비몽: http://localhost:${port}`);
  if (host === '0.0.0.0') {
    for (const net of Object.values(networkInterfaces()).flat()) {
      if (net?.family === 'IPv4' && !net.internal) console.log(`같은 와이파이의 아이폰에서: http://${net.address}:${port}`);
    }
  }
  if (!mailer.live) console.log('메일 설정이 없어 인증번호를 이 터미널에 표시합니다. (.env.example 참고)');
});

// 쓰던 내용이 온전히 디스크에 남도록 DB를 닫고 끝낸다.
let closing = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    app.close();
    app.closeAllConnections();
    void db.close().finally(() => process.exit(0));
  });
}
