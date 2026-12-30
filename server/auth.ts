import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Account, CodeRequest } from '../shared/types.d.ts';
import type { Db, Queryable } from './db.ts';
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

export function createAuth(db: Db, mailer: Mailer) {
  // 개인 정보가 남지 않게 이메일과 IP는 해시로 센다.
  async function limit(name: string, max: number, windowMs: number): Promise<void> {
    const [{ count }] = await db.query<{ count: number }>(`
      insert into rate_limits as r (key, count, resets_at) values ($1, 1, now() + $2::float8 * interval '1 millisecond')
      on conflict (key) do update set
        count = case when r.resets_at < now() then 1 else r.count + 1 end,
        resets_at = case when r.resets_at < now() then excluded.resets_at else r.resets_at end
      returning count`, [sha(name), windowMs]);
    if (count > max) throw new HttpError(429, '시도가 너무 많아요. 잠시 후 다시 해 주세요.');
  }

  const findUser = async (email: string) =>
    (await db.query<UserRow>('select id, email, password_hash from users where email = $1', [email])).at(0);

  async function startSession(q: Queryable, userId: number): Promise<string> {
    const token = newToken();
    await q.query(`insert into sessions (token_hash, user_id, expires_at)
      values ($1, $2, now() + $3::float8 * interval '1 millisecond')`, [sha(token), userId, SESSION_TTL]);
    return token;
  }

  async function forgetExpired(): Promise<void> {
    await db.query('delete from pending where expires_at < now()');
    await db.query('delete from sessions where expires_at < now()');
    await db.query('delete from rate_limits where resets_at < now()');
  }

  // 가입과 비밀번호 재설정 모두: 인증번호를 보내고, 확인되면 새 비밀번호를 적용한다.
  async function request(purpose: Purpose, body: JsonBody, ip: string): Promise<CodeRequest> {
    const email = parseEmail(body.email);
    const password = parsePassword(body.password);
    if (purpose === 'signup' && body.agreed !== true) throw new HttpError(400, '나이와 이용약관을 확인하고 체크해 주세요.');
    await limit(`mail-ip:${ip}`, 20, 3_600_000);
    await limit(`mail:${email}`, 5, 3_600_000);
    const exists = Boolean(await findUser(email));
    if (purpose === 'signup' && exists) throw new HttpError(409, '이미 가입된 이메일이에요. 로그인해 주세요.');
    if (purpose === 'reset' && !exists) throw new HttpError(404, '가입되지 않은 이메일이에요.');

    const token = newToken();
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    await forgetExpired();
    await db.query(`insert into pending (token_hash, purpose, email, password_hash, code_hash, expires_at)
      values ($1, $2, $3, $4, $5, now() + $6::float8 * interval '1 millisecond')`,
    [sha(token), purpose, email, await hashPassword(password), sha(token + code), CODE_TTL]);
    try {
      await mailer.send({
        to: email,
        subject: purpose === 'signup' ? '나비몽 가입 인증번호' : '나비몽 비밀번호 재설정 인증번호',
        code,
      });
    } catch (e) {
      console.error('메일 발송 실패:', e instanceof Error ? e.message : e);
      await db.query('delete from pending where token_hash = $1', [sha(token)]);
      throw new HttpError(502, '인증 메일을 보내지 못했어요. 메일 설정을 확인해 주세요.');
    }
    return { token, mailSent: mailer.live };
  }

  async function verify(body: JsonBody): Promise<SignedIn> {
    const token = String(body.token ?? '');
    const code = String(body.code ?? '').trim();
    // 확인보다 먼저 횟수를 올려, 동시에 여러 번 보내도 정해진 횟수를 넘지 못하게 한다.
    const [row] = await db.query<PendingRow>(`update pending set attempts = attempts + 1
      where token_hash = $1 and expires_at > now() and attempts < $2 returning *`, [sha(token), MAX_CODE_ATTEMPTS]);
    if (!row) throw new HttpError(410, '인증번호가 만료됐어요. 처음부터 다시 해 주세요.');
    if (sha(token + code) !== row.code_hash) throw new HttpError(400, '인증번호가 맞지 않아요.');
    return db.transaction(async (tx) => {
      const [user] = row.purpose === 'signup'
        ? await tx.query<User>(`insert into users (email, password_hash) values ($1, $2)
            on conflict (email) do nothing returning id, email`, [row.email, row.password_hash])
        : await tx.query<User>('update users set password_hash = $2 where email = $1 returning id, email', [row.email, row.password_hash]);
      if (!user) {
        throw row.purpose === 'signup'
          ? new HttpError(409, '이미 가입된 이메일이에요. 로그인해 주세요.')
          : new HttpError(404, '가입되지 않은 이메일이에요.');
      }
      if (row.purpose === 'reset') await tx.query('delete from sessions where user_id = $1', [user.id]);
      await tx.query('delete from pending where email = $1', [row.email]);
      return { user, session: await startSession(tx, user.id) };
    });
  }

  async function login(body: JsonBody, ip: string): Promise<SignedIn> {
    const email = parseEmail(body.email);
    await limit(`login-ip:${ip}`, 50, 900_000);
    await limit(`login:${email}`, 10, 900_000);
    const user = await findUser(email);
    if (!user || !(await checkPassword(String(body.password ?? '').slice(0, 200), user.password_hash))) {
      throw new HttpError(401, '이메일이나 비밀번호가 맞지 않아요.');
    }
    await db.query('delete from rate_limits where key = $1', [sha(`login:${email}`)]);
    return { user, session: await startSession(db, user.id) };
  }

  const userFor = async (token: string) => token
    ? (await db.query<User>(`select users.id, users.email from sessions join users on users.id = sessions.user_id
        where token_hash = $1 and expires_at > now()`, [sha(token)])).at(0)
    : undefined;

  const logout = (token: string) => db.query('delete from sessions where token_hash = $1', [sha(token)]);

  // 회원 탈퇴. 꿈, 태그, 이미지, 로그인 정보는 users를 지울 때 함께 지워진다(on delete cascade).
  async function withdraw({ id, email }: User, body: JsonBody): Promise<void> {
    await limit(`withdraw:${id}`, 10, 900_000);
    const user = await findUser(email);
    if (!user || !(await checkPassword(String(body.password ?? '').slice(0, 200), user.password_hash))) {
      throw new HttpError(400, '비밀번호가 맞지 않아요.');
    }
    await db.transaction(async (tx) => {
      await tx.query('delete from pending where email = $1', [email]);
      await tx.query('delete from users where id = $1', [id]);
    });
  }

  return { request, verify, login, userFor, logout, withdraw, sessionSeconds: SESSION_TTL / 1000 };
}
