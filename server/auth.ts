import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Account, CodeRequest } from '../shared/types.d.ts';
import type { Db, Queryable } from './db.ts';
import type { GoogleProfile } from './google.ts';
import type { Mailer } from './mail.ts';

const scryptAsync = promisify<string, Buffer, number, Buffer>(scrypt);
const CODE_TTL = 10 * 60_000;
// 인증을 마친 뒤 비밀번호를 정하거나 약관에 동의할 때까지 기다리는 시간.
const FINISH_TTL = 30 * 60_000;
const SESSION_TTL = 90 * 86_400_000;
const MAX_CODE_ATTEMPTS = 5;

export type JsonBody = Record<string, unknown>;
type Purpose = 'signup' | 'reset';

export interface User extends Account {
  id: number;
}
interface UserRow extends User {
  password_hash: string | null;
  google_sub: string | null;
}
interface PendingRow {
  purpose: Purpose;
  email: string;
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
export const newToken = () => randomBytes(32).toString('base64url');

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 64);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

async function checkPassword(value: unknown, stored: string | null): Promise<boolean> {
  if (!stored) return false;
  const password = String(value ?? '').slice(0, 200);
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

const ACCOUNT = 'id, email, password_hash is not null as "hasPassword", google_sub is not null as "hasGoogle"';
const EXPIRED = '시간이 지나 이어서 할 수 없어요. 처음부터 다시 해 주세요.';
const TAKEN = '이미 가입된 이메일이에요. 로그인해 주세요.';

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
    (await db.query<UserRow>(`select ${ACCOUNT}, password_hash, google_sub from users where email = $1`, [email])).at(0);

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

  // 가입과 비밀번호 재설정 모두: 인증번호를 보내고(request), 확인하고(verify), 비밀번호를 정한다(finish).
  async function request(purpose: Purpose, body: JsonBody, ip: string): Promise<CodeRequest> {
    const email = parseEmail(body.email);
    if (purpose === 'signup' && body.agreed !== true) throw new HttpError(400, '나이와 이용약관을 확인하고 체크해 주세요.');
    await limit(`mail-ip:${ip}`, 20, 3_600_000);
    await limit(`mail:${email}`, 5, 3_600_000);
    const exists = Boolean(await findUser(email));
    if (purpose === 'signup' && exists) throw new HttpError(409, TAKEN);
    if (purpose === 'reset' && !exists) throw new HttpError(404, '가입되지 않은 이메일이에요.');

    const token = newToken();
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    await forgetExpired();
    await db.query(`insert into pending (token_hash, purpose, email, code_hash, expires_at)
      values ($1, $2, $3, $4, now() + $5::float8 * interval '1 millisecond')`,
    [sha(token), purpose, email, sha(token + code), CODE_TTL]);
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

  async function verify(body: JsonBody): Promise<void> {
    const token = String(body.token ?? '');
    const code = String(body.code ?? '').trim();
    // 확인보다 먼저 횟수를 올려, 동시에 여러 번 보내도 정해진 횟수를 넘지 못하게 한다.
    const [row] = await db.query<PendingRow>(`update pending set attempts = attempts + 1
      where token_hash = $1 and not verified and expires_at > now() and attempts < $2
      returning purpose, email, code_hash`, [sha(token), MAX_CODE_ATTEMPTS]);
    if (!row) throw new HttpError(410, '인증번호가 만료됐어요. 처음부터 다시 해 주세요.');
    if (sha(token + code) !== row.code_hash) throw new HttpError(400, '인증번호가 맞지 않아요.');
    await db.query(`update pending set verified = true, expires_at = now() + $2::float8 * interval '1 millisecond'
      where token_hash = $1`, [sha(token), FINISH_TTL]);
  }

  async function finish(body: JsonBody): Promise<SignedIn> {
    const passwordHash = await hashPassword(parsePassword(body.password));
    return db.transaction(async (tx) => {
      // 지우면서 꺼내, 같은 요청이 겹쳐도 한 번만 쓰이게 한다.
      const [row] = await tx.query<PendingRow>(`delete from pending
        where token_hash = $1 and verified and purpose <> 'google' and expires_at > now() returning purpose, email`, [sha(String(body.token ?? ''))]);
      if (!row) throw new HttpError(410, EXPIRED);
      const [user] = row.purpose === 'signup'
        ? await tx.query<User>(`insert into users (email, password_hash) values ($1, $2)
            on conflict (email) do nothing returning ${ACCOUNT}`, [row.email, passwordHash])
        : await tx.query<User>(`update users set password_hash = $2 where email = $1 returning ${ACCOUNT}`, [row.email, passwordHash]);
      if (!user) throw row.purpose === 'signup' ? new HttpError(409, TAKEN) : new HttpError(404, '가입되지 않은 이메일이에요.');
      if (row.purpose === 'reset') await tx.query('delete from sessions where user_id = $1', [user.id]);
      await tx.query('delete from pending where email = $1', [row.email]);
      return { user, session: await startSession(tx, user.id) };
    });
  }

  // Google이 확인해 준 사람을 로그인시킨다. 처음이면 약관에 동의할 때까지 가입을 미루고 join에 쓸 token을 준다.
  async function google({ sub, email: address, managed }: GoogleProfile): Promise<SignedIn | { token: string }> {
    const email = parseEmail(address);
    const [known] = await db.query<User>(`select ${ACCOUNT} from users where google_sub = $1`, [sub]);
    if (known) return { user: known, session: await startSession(db, known.id) };

    const same = await findUser(email);
    if (same) {
      // Google이 직접 관리하지 않는 주소는 지금 주인이 다를 수 있어, 이미 있는 계정에 이어 주지 않는다.
      if (!managed || same.google_sub) throw new HttpError(409, TAKEN);
      const [linked] = await db.query<User>(`update users set google_sub = $2 where id = $1 and google_sub is null returning ${ACCOUNT}`, [same.id, sub]);
      if (!linked) throw new HttpError(409, TAKEN);
      return { user: linked, session: await startSession(db, linked.id) };
    }
    const token = newToken();
    await forgetExpired();
    await db.query(`insert into pending (token_hash, purpose, email, google_sub, verified, expires_at)
      values ($1, 'google', $2, $3, true, now() + $4::float8 * interval '1 millisecond')`, [sha(token), email, sub, FINISH_TTL]);
    return { token };
  }

  // 로그인한 사람이 고른 Google 계정을 이어 준다. 본인이 양쪽에 모두 로그인했으므로 이메일이 달라도 된다.
  async function linkGoogle(user: User, { sub }: GoogleProfile): Promise<void> {
    const [linked] = await db.query(`update users set google_sub = $2
      where id = $1 and (google_sub is null or google_sub = $2)
        and not exists (select 1 from users other where other.google_sub = $2 and other.id <> $1) returning id`, [user.id, sub]);
    if (!linked) throw new HttpError(409, '이미 다른 계정에 연결된 Google 계정이에요.');
  }

  async function unlinkGoogle(user: User): Promise<void> {
    // 비밀번호가 없으면 Google이 유일한 로그인 방법이라 끊지 않는다.
    const [left] = await db.query('update users set google_sub = null where id = $1 and password_hash is not null returning id', [user.id]);
    if (!left) throw new HttpError(400, '비밀번호를 먼저 정해야 연결을 끊을 수 있어요.');
  }

  async function joining(token: string): Promise<{ email: string }> {
    const [row] = await db.query<{ email: string }>(`select email from pending
      where token_hash = $1 and purpose = 'google' and expires_at > now()`, [sha(token)]);
    if (!row) throw new HttpError(410, EXPIRED);
    return row;
  }

  async function join(token: string, body: JsonBody): Promise<SignedIn> {
    if (body.agreed !== true) throw new HttpError(400, '나이와 이용약관을 확인하고 체크해 주세요.');
    return db.transaction(async (tx) => {
      const [row] = await tx.query<{ email: string; google_sub: string }>(`delete from pending
        where token_hash = $1 and purpose = 'google' and expires_at > now() returning email, google_sub`, [sha(token)]);
      if (!row) throw new HttpError(410, EXPIRED);
      const [user] = await tx.query<User>(`insert into users (email, google_sub) values ($1, $2)
        on conflict do nothing returning ${ACCOUNT}`, [row.email, row.google_sub]);
      if (!user) throw new HttpError(409, TAKEN);
      await tx.query('delete from pending where email = $1', [row.email]);
      return { user, session: await startSession(tx, user.id) };
    });
  }

  async function login(body: JsonBody, ip: string): Promise<SignedIn> {
    const email = parseEmail(body.email);
    await limit(`login-ip:${ip}`, 50, 900_000);
    await limit(`login:${email}`, 10, 900_000);
    const user = await findUser(email);
    if (!user || !(await checkPassword(body.password, user.password_hash))) {
      throw new HttpError(401, '이메일이나 비밀번호가 맞지 않아요.');
    }
    await db.query('delete from rate_limits where key = $1', [sha(`login:${email}`)]);
    return { user, session: await startSession(db, user.id) };
  }

  const userFor = async (token: string) => token
    ? (await db.query<User>(`select ${ACCOUNT} from sessions join users on users.id = sessions.user_id
        where token_hash = $1 and expires_at > now()`, [sha(token)])).at(0)
    : undefined;

  const logout = (token: string) => db.query('delete from sessions where token_hash = $1', [sha(token)]);

  // 회원 탈퇴. 꿈, 태그, 이미지, 로그인 정보는 users를 지울 때 함께 지워진다(on delete cascade).
  async function withdraw({ id, email }: User, body: JsonBody): Promise<void> {
    await limit(`withdraw:${id}`, 10, 900_000);
    const user = await findUser(email);
    // 비밀번호가 없는 Google 계정은 '탈퇴'라고 적어 확인한다.
    if (user && !user.password_hash) {
      if (String(body.confirm ?? '').trim() !== '탈퇴') throw new HttpError(400, '확인 칸에 "탈퇴"라고 적어 주세요.');
    } else if (!user || !(await checkPassword(body.password, user.password_hash))) {
      throw new HttpError(400, '비밀번호가 맞지 않아요.');
    }
    await db.transaction(async (tx) => {
      await tx.query('delete from pending where email = $1', [email]);
      await tx.query('delete from users where id = $1', [id]);
    });
  }

  return { limit, request, verify, finish, google, linkGoogle, unlinkGoogle, joining, join, login, userFor, logout, withdraw, sessionSeconds: SESSION_TTL / 1000 };
}
