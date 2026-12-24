import { join } from 'node:path';
import { networkInterfaces } from 'node:os';
import { createApp } from './app.ts';
import { createMailer } from './mail.ts';

const port = Number(process.env.PORT || 4477);
const host = process.env.HOST || '127.0.0.1';
const mailer = createMailer();
const app = createApp({
  dataDir: process.env.DATA_DIR || join(import.meta.dirname, '../data'),
  mailer,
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
