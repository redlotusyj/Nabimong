import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import type { Account, CodeRequest } from '../shared/types.d.ts';
import { transaction } from './db.ts';
import type { Mailer } from './mail.ts';

const scryptAsync = promisify<string, Buffer, number, Buffer>(scrypt);
const CODE_TTL = 10 * 60_000;
const SESSION_TTL = 90 * 86_400_000;
const MAX_CODE_ATTEMPTS = 5;

export type JsonBody = Record<string, unknown>;
type Purpose = 'signup' | 'reset';

export interface User extends Account {
  id: number;
}
interface UserRow extends User {
  password_hash: string;
}
interface PendingRow {
  token_hash: string;
  purpose: Purpose;
  email: string;
  password_hash: string;
  code_hash: string;
  attempts: number;
  expires_at: number;
}
export interface SignedIn {
  user: User;
  session: string;
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 64);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [salt, key] = stored.split(':').map((h) => Buffer.from(h, 'hex')) as [Buffer, Buffer];
  return timingSafeEqual(await scryptAsync(password, salt, 64), key);
}

function parseEmail(value: unknown): string {
  const email = String(value ?? '').trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(email)) {
    throw new HttpError(400, '이메일 주소를 다시 확인해 주세요.');
  }
  return email;
}

function parsePassword(value: unknown): string {
  if (typeof value !== 'string' || value.length < 8 || value.length > 200) {
    throw new HttpError(400, '비밀번호는 8자 이상으로 정해 주세요.');
  }
  return value;
}

export function createAuth(db: DatabaseSync, mailer: Mailer) {
  const hits = new Map<string, { count: number; until: number }>();
  function limit(key: string, max: number, windowMs: number): void {
    const now = Date.now();
    if (hits.size > 5000) for (const [k, v] of hits) if (v.until < now) hits.delete(k);
    const hit = hits.get(key);
    if (!hit || hit.until < now) hits.set(key, { count: 1, until: now + windowMs });
    else if (++hit.count > max) throw new HttpError(429, '시도가 너무 많아요. 잠시 후 다시 해 주세요.');
  }

  const findUser = (email: string) =>
    db.prepare('SELECT * FROM users WHERE email = ?').get(email) as UserRow | undefined;

  function startSession(userId: number): string {
    const token = newToken();
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(sha(token), userId, Date.now() + SESSION_TTL);
    return token;
  }

  // 가입과 비밀번호 재설정 모두: 인증번호를 보내고, 확인되면 새 비밀번호를 적용한다.
  async function request(purpose: Purpose, body: JsonBody, ip: string): Promise<CodeRequest> {
    const email = parseEmail(body.email);
    const password = parsePassword(body.password);
    limit(`mail-ip:${ip}`, 20, 3_600_000);
    limit(`mail:${email}`, 5, 3_600_000);
    const exists = Boolean(findUser(email));
    if (purpose === 'signup' && exists) throw new HttpError(409, '이미 가입된 이메일이에요. 로그인해 주세요.');
    if (purpose === 'reset' && !exists) throw new HttpError(404, '가입되지 않은 이메일이에요.');

    const token = newToken();
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    const passwordHash = await hashPassword(password);
    db.prepare('DELETE FROM pending WHERE expires_at < ?').run(Date.now());
    db.prepare(`INSERT INTO pending (token_hash, purpose, email, password_hash, code_hash, expires_at)
                VALUES (?, ?, ?, ?, ?, ?)`)
      .run(sha(token), purpose, email, passwordHash, sha(token + code), Date.now() + CODE_TTL);
    try {
      await mailer.send({
        to: email,
        subject: purpose === 'signup' ? '나비몽 가입 인증번호' : '나비몽 비밀번호 재설정 인증번호',
        code,
      });
    } catch (e) {
      console.error('메일 발송 실패:', e instanceof Error ? e.message : e);
      db.prepare('DELETE FROM pending WHERE token_hash = ?').run(sha(token));
      throw new HttpError(502, '인증 메일을 보내지 못했어요. 메일 설정을 확인해 주세요.');
    }
    return { token, mailSent: mailer.live };
  }

  function verify(body: JsonBody): SignedIn {
    const token = String(body.token ?? '');
    const code = String(body.code ?? '').trim();
    const row = db.prepare('SELECT * FROM pending WHERE token_hash = ?').get(sha(token)) as PendingRow | undefined;
    if (!row || row.expires_at < Date.now() || row.attempts >= MAX_CODE_ATTEMPTS) {
      throw new HttpError(410, '인증번호가 만료됐어요. 처음부터 다시 해 주세요.');
    }
    if (sha(token + code) !== row.code_hash) {
      db.prepare('UPDATE pending SET attempts = attempts + 1 WHERE token_hash = ?').run(row.token_hash);
      throw new HttpError(400, '인증번호가 맞지 않아요.');
    }
    return transaction(db, () => {
      if (row.purpose === 'signup') {
        if (findUser(row.email)) throw new HttpError(409, '이미 가입된 이메일이에요. 로그인해 주세요.');
        db.prepare('INSERT INTO users (email, password_hash, created_at) VALUES (?, ?, ?)')
          .run(row.email, row.password_hash, Date.now());
      } else {
        db.prepare('UPDATE users SET password_hash = ? WHERE email = ?').run(row.password_hash, row.email);
        db.prepare('DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ?)').run(row.email);
      }
      db.prepare('DELETE FROM pending WHERE email = ?').run(row.email);
      const user = findUser(row.email);
      if (!user) throw new HttpError(404, '가입되지 않은 이메일이에요.');
      return { user, session: startSession(user.id) };
    });
  }

  async function login(body: JsonBody, ip: string): Promise<SignedIn> {
    const email = parseEmail(body.email);
    limit(`login-ip:${ip}`, 50, 900_000);
    limit(`login:${email}`, 10, 900_000);
    const user = findUser(email);
    if (!user || !(await checkPassword(String(body.password ?? '').slice(0, 200), user.password_hash))) {
      throw new HttpError(401, '이메일이나 비밀번호가 맞지 않아요.');
    }
    hits.delete(`login:${email}`);
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
    return { user, session: startSession(user.id) };
  }

  const userFor = (token: string) => db.prepare(`
    SELECT users.id, users.email FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE token_hash = ? AND expires_at > ?`).get(sha(token), Date.now()) as User | undefined;

  const logout = (token: string) => db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));

  return { request, verify, login, userFor, logout, sessionSeconds: SESSION_TTL / 1000 };
}
