import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Db } from '../server/db.ts';
import { openLocalDb } from '../server/db-local.ts';
import { createGoogle } from '../server/google.ts';
import { createLocalServer } from '../server/local.ts';
import type { Mail } from '../server/mail.ts';
import type { DreamInput } from '../shared/types.d.ts';

const mails: Mail[] = [];
const lastCode = () => mails.at(-1)?.code ?? '';
// Google 대신 답하는 가짜 토큰 서버. claims에 적은 내용으로 토큰을 만들어 준다.
let claims: Record<string, unknown> = {};
const fakeGoogle: typeof fetch = async (_url, init) => {
  assert.equal((init?.body as URLSearchParams).get('client_secret'), 'key');
  return Response.json({ id_token: `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.x` });
};
let db: Db;
let server: Server;
let base: string;
before(async () => {
  db = await openLocalDb();
  server = createLocalServer({ db, google: createGoogle({ GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'key' }, fakeGoogle), mailer: { live: true, send: async (m) => { mails.push(m); } } });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await db.close();
});

// 응답 모양은 각 테스트가 직접 검증하므로 json은 any로 둔다.
interface Reply { status: number; json: any; cookie?: string }
async function call(method: string, path: string, body?: unknown, cookie?: string, headers: Record<string, string> = { 'X-Dream-Diary': '1' }): Promise<Reply> {
  const res = await fetch(base + path, {
    method, headers: { ...headers, ...(cookie && { Cookie: cookie }) },
    body: body instanceof Uint8Array ? new Uint8Array(body) : body ? JSON.stringify(body) : undefined,
  });
  const json = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  return { status: res.status, json, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
async function join_(email: string, password = 'password-1') {
  const { json } = await call('POST', '/signup', { email, agreed: true });
  await call('POST', '/verify', { token: json.token, code: lastCode() });
  return (await call('POST', '/finish', { token: json.token, password })).cookie;
}
const dream = (x: Partial<DreamInput> = {}) => ({ date: '2026-12-24', kind: 'normal', content: '꿈', ...x });
const png = Uint8Array.from(Buffer.from('89504e470d0a1a0a00ff', 'hex'));

test('인증해야 가입되고, 같은 이메일은 대소문자가 달라도 거절한다', async () => {
  const { json } = await call('POST', '/signup', { email: 'a@example.com', agreed: true });
  assert.equal((await call('POST', '/login', { email: 'a@example.com', password: 'password-1' })).status, 401);
  const code = lastCode();
  const wrong = code === '000000' ? '000001' : '000000';
  assert.equal((await call('POST', '/verify', { token: json.token, code: wrong })).status, 400);
  const finish = (password: string) => call('POST', '/finish', { token: json.token, password });
  assert.equal((await finish('password-1')).status, 410, '인증 전에는 비밀번호를 정할 수 없다');
  assert.equal((await call('POST', '/verify', { token: json.token, code })).cookie, undefined);
  assert.equal((await call('POST', '/login', { email: 'a@example.com', password: 'password-1' })).status, 401);
  assert.equal((await finish('short')).status, 400);
  assert.equal((await finish('password-1')).status, 200);
  assert.equal((await finish('password-9')).status, 410, '한 번만 쓸 수 있다');
  assert.equal((await call('POST', '/signup', { email: 'A@Example.com', agreed: true })).status, 409);
  assert.equal((await call('POST', '/login', { email: 'a@example.com', password: 'password-1' })).status, 200);
});

test('인증번호를 5번 틀리면 맞는 번호도 막는다', async () => {
  const { json } = await call('POST', '/signup', { email: 'brute@example.com', agreed: true });
  const code = lastCode();
  for (let i = 0; i < 5; i++) await call('POST', '/verify', { token: json.token, code: 'x' });
  assert.equal((await call('POST', '/verify', { token: json.token, code })).status, 410);
});

test('비밀번호 재설정은 인증 후 적용되고 기존 로그인을 끊는다', async () => {
  const old = await join_('reset@example.com');
  const { json } = await call('POST', '/reset', { email: 'reset@example.com' });
  await call('POST', '/verify', { token: json.token, code: lastCode() });
  assert.equal((await call('GET', '/me', null, old)).status, 200);
  await call('POST', '/finish', { token: json.token, password: 'password-new' });
  assert.equal((await call('GET', '/me', null, old)).status, 401);
  assert.equal((await call('POST', '/login', { email: 'reset@example.com', password: 'password-new' })).status, 200);
});

test('기록, 달력, 내용·태그 검색, 수정, 삭제', async () => {
  const c = await join_('diary@example.com');
  const img = (await call('POST', '/images', png, c)).json.id;
  const made = (await call('POST', '/dreams', dream({
    content: '뱀에게 물렸다 100%', kind: 'nightmare', tags: ['#무서움', '무서움', ' 뱀 '], images: [img], mood: 2, body: 4, conditionNote: '야근',
  }), c)).json;
  assert.deepEqual(made.tags, ['무서움', '뱀']);
  assert.equal(made.interpretations[0].id, 'snake');
  assert.ok(Math.abs(Date.now() - Date.parse(made.createdAt)) < 60_000, '기록한 시간을 함께 준다');
  await call('POST', '/dreams', dream({ date: '2026-11-30', content: '바다에서 놀았다', tags: ['바다'] }), c);
  const count = async (qs: Record<string, string>) => (await call('GET', `/dreams?${new URLSearchParams(qs)}`, null, c)).json.length;
  assert.equal(await count({ month: '2026-12' }), 1);
  assert.equal(await count({ q: '물렸' }), 1);
  assert.equal(await count({ q: '#무서' }), 1);
  assert.equal(await count({ q: '야근 뱀' }), 1);
  assert.equal(await count({ q: '%' }), 1);
  assert.equal(await count({ tag: '바다' }), 1);
  assert.equal(await count({ kind: 'nightmare' }), 1);
  assert.equal((await call('GET', `/images/${img}`, null, c)).status, 200);
  const edited = (await call('PUT', `/dreams/${made.id}`, dream({ content: '고침' }), c)).json;
  assert.deepEqual([edited.content, edited.tags, edited.images], ['고침', [], []]);
  assert.equal(edited.createdAt, made.createdAt, '고쳐도 처음 기록한 시간은 그대로다');
  assert.equal((await call('GET', `/images/${img}`, null, c)).status, 404);
  assert.equal((await call('DELETE', `/dreams/${made.id}`, null, c)).status, 200);
  assert.equal(await count({}), 1);
});

test('다른 사람의 꿈과 이미지에는 접근할 수 없다', async () => {
  const a = await join_('owner@example.com');
  const b = await join_('other@example.com');
  const img = (await call('POST', '/images', png, a)).json.id;
  const { id } = (await call('POST', '/dreams', dream({ images: [img] }), a)).json;
  const attempts: [string, string, unknown?][] = [['GET', `/dreams/${id}`], ['PUT', `/dreams/${id}`, dream()], ['DELETE', `/dreams/${id}`], ['GET', `/images/${img}`]];
  for (const [m, p, body] of attempts) {
    assert.equal((await call(m, p, body, b)).status, 404);
  }
  assert.equal((await call('POST', '/dreams', dream({ images: [img] }), b)).status, 400);
  assert.equal((await call('GET', '/dreams', null, b)).json.length, 0);
});

test('잘못된 입력과 외부 사이트 요청을 거절한다', async () => {
  const c = await join_('input@example.com');
  assert.equal((await call('POST', '/dreams', dream({ date: '2026-02-30' }), c)).status, 400);
  assert.equal((await call('POST', '/dreams', { ...dream(), kind: 'x' }, c)).status, 400);
  assert.equal((await call('POST', '/dreams', dream({ content: ' ' }), c)).status, 400);
  assert.equal((await call('POST', '/images', Uint8Array.from([60, 115, 118, 103]), c)).status, 415);
  assert.equal((await call('POST', '/dreams', dream(), c, {})).status, 403);
  assert.equal((await call('GET', '/dreams')).status, 401);
});

test('이미지는 올린 그대로 돌려주고, 너무 크면 거절한다', async () => {
  const c = await join_('image@example.com');
  const { id } = (await call('POST', '/images', png, c)).json;
  const res = await fetch(`${base}/images/${id}`, { headers: { Cookie: c ?? '' } });
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), png);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal((await call('POST', '/images', new Uint8Array(4_100_000), c)).status, 413);
});

test('태그는 대소문자를 묶어 세고, 이상한 글자에도 멈추지 않는다', async () => {
  const c = await join_('tags@example.com');
  await call('POST', '/dreams', dream({ tags: ['Flying'] }), c);
  await call('POST', '/dreams', dream({ tags: ['flying'], content: '널\0문자' }), c);
  assert.deepEqual((await call('GET', '/tags', null, c)).json.map((t: { count: number }) => t.count), [2]);
  assert.equal((await call('GET', '/dreams?tag=FLYING', null, c)).json.length, 2);
  assert.equal((await call('GET', '/dreams?q=%00%27%5C', null, c)).status, 200);
  assert.equal((await call('GET', '/dreams/999999999999', null, c)).status, 404);
});

test('자주 꾸는 꿈을 세고, 그 꿈만 골라 보여 준다', async () => {
  // 가입 메일은 한 시간에 20통까지라, 앞에서 만든 계정으로 로그인해 쓴다.
  const c = (await call('POST', '/login', { email: 'tags@example.com', password: 'password-1' })).cookie;
  for (const content of ['뱀에게 쫓겼다', '구렁이가 집에 들어왔다', '바다에 갔다']) await call('POST', '/dreams', dream({ content }), c);
  assert.deepEqual((await call('GET', '/frequent', null, c)).json, [{ id: 'snake', title: '뱀이 나오는 꿈', count: 2 }]);
  const found = (await call('GET', '/dreams?symbol=snake', null, c)).json;
  assert.deepEqual(found.map((d: { content: string }) => d.content).sort(), ['구렁이가 집에 들어왔다', '뱀에게 쫓겼다']);
  assert.equal((await call('GET', '/dreams?symbol=snake&q=구렁이', null, c)).json.length, 1);
  assert.equal((await call('GET', '/dreams?symbol=nope', null, c)).json.length, 0);
  assert.equal((await call('GET', '/frequent')).status, 401);
});

test('로그인을 여러 번 틀리면 잠시 막고, 같은 인증으로 동시에 가입해도 계정은 하나다', async () => {
  await join_('limit@example.com');
  const tries = [];
  for (let i = 0; i < 11; i++) tries.push((await call('POST', '/login', { email: 'limit@example.com', password: 'nope-nope' })).status);
  assert.deepEqual([tries[0], tries.at(-1)], [401, 429]);

  const { json } = await call('POST', '/signup', { email: 'race@example.com', agreed: true });
  await call('POST', '/verify', { token: json.token, code: lastCode() });
  const both = await Promise.all([1, 2].map(() => call('POST', '/finish', { token: json.token, password: 'password-1' })));
  assert.equal(both.filter((r) => r.status === 200).length, 1);
});

test('동의하지 않으면 가입할 수 없다', async () => {
  const sent = mails.length;
  assert.equal((await call('POST', '/signup', { email: 'no@example.com' })).status, 400);
  assert.equal(mails.length, sent);
});

test('탈퇴는 비밀번호를 확인하고, 그 사람의 정보만 모두 지운다', async () => {
  const [gone, stays] = [await join_('leave@example.com'), await join_('stay@example.com')];
  for (const c of [gone, stays]) {
    const img = (await call('POST', '/images', png, c)).json.id;
    await call('POST', '/images', png, c);
    await call('POST', '/dreams', dream({ tags: ['바다'], images: [img] }), c);
  }
  await call('POST', '/reset', { email: 'leave@example.com' });
  const [{ id }] = await db.query<{ id: number }>("select id from users where email = 'leave@example.com'");
  const rows = async () => (await db.query<{ n: number }>(`select (select count(*) from users where id = $1)
    + (select count(*) from sessions where user_id = $1) + (select count(*) from dreams where user_id = $1)
    + (select count(*) from images where user_id = $1) + (select count(*) from pending where email = 'leave@example.com')
    + (select count(*) from dream_tags where dream_id not in (select id from dreams where user_id <> $1)) as n`, [id]))[0].n;
  const before = Number(await rows());
  assert.equal(before, 7);

  assert.equal((await call('DELETE', '/me', { password: 'wrong-one' }, gone)).status, 400);
  assert.equal((await call('DELETE', '/me', { password: 'password-1' })).status, 401);
  assert.equal(Number(await rows()), before);

  assert.equal((await call('DELETE', '/me', { password: 'password-1' }, gone)).status, 200);
  assert.equal(Number(await rows()), 0);
  assert.equal((await call('GET', '/me', null, gone)).status, 401);
  assert.equal((await call('POST', '/login', { email: 'leave@example.com', password: 'password-1' })).status, 401);
  assert.equal((await call('GET', '/dreams', null, stays)).json.length, 1);
});

test('약관과 개인정보처리방침은 로그인하지 않아도 열린다', async () => {
  for (const [page, title] of [['terms', '이용약관'], ['privacy', '개인정보처리방침']]) {
    const res = await fetch(new URL(`/${page}.html`, base));
    assert.equal(res.status, 200);
    assert.match(await res.text(), new RegExp(`<h1>${title}</h1>`));
  }
});

/* Google 로그인 */
async function google(profile: Record<string, unknown>, change: (sent: { state: string; cookie: string }) => { state: string; cookie: string } = (x) => x, link?: string) {
  const start = await fetch(`${base}/google${link ? '?link' : ''}`, { redirect: 'manual' });
  const asked = new URL(start.headers.get('location')!).searchParams;
  assert.equal(asked.get('redirect_uri'), `${base}/google/callback`);
  claims = {
    iss: 'https://accounts.google.com', aud: 'id', exp: Date.now() / 1000 + 60, nonce: asked.get('nonce'), email_verified: true, ...profile,
  };
  const { state, cookie } = change({ state: asked.get('state')!, cookie: start.headers.getSetCookie()[0].split(';')[0] });
  const res = await fetch(`${base}/google/callback?${new URLSearchParams({ code: 'c', state })}`, { redirect: 'manual', headers: { Cookie: link ? `${cookie}; ${link}` : cookie } });
  const cookies = res.headers.getSetCookie().map((c) => c.split(';')[0]);
  return { to: res.headers.get('location'), sid: cookies.find((c) => /^sid=./.test(c)), joining: cookies.find((c) => /^joining=./.test(c)) };
}

test('Google로 처음 오면 동의해야 가입되고, 다음부터는 바로 로그인된다', async () => {
  const me = { sub: 'g-1', email: 'New@gmail.com' };
  const first = await google(me);
  assert.deepEqual([first.to, first.sid], ['/#/google/join', undefined]);
  assert.deepEqual((await call('GET', '/join', null, first.joining)).json, { email: 'new@gmail.com' });
  assert.equal((await call('POST', '/join', {}, first.joining)).status, 400);
  assert.equal((await call('POST', '/join', { agreed: true })).status, 410);
  assert.deepEqual((await call('POST', '/join', { agreed: true }, first.joining)).json, { email: 'new@gmail.com', hasPassword: false, hasGoogle: true });
  assert.equal((await call('POST', '/join', { agreed: true }, first.joining)).status, 410);

  const again = await google({ ...me, email: 'renamed@gmail.com' });
  assert.equal(again.to, '/#/write');
  assert.equal((await call('GET', '/me', null, again.sid)).json.email, 'new@gmail.com');
  assert.equal((await call('POST', '/login', { email: 'new@gmail.com', password: '' })).status, 401);
  assert.equal((await call('DELETE', '/me', { password: '' }, again.sid)).status, 400);
  assert.equal((await call('DELETE', '/me', { confirm: '탈퇴' }, again.sid)).status, 200);
  assert.equal((await google(me)).to, '/#/google/join');
});

test('이메일로 가입한 계정은 Google이 관리하는 주소일 때만 이어 준다', async () => {
  await join_('same@gmail.com');
  const linked = await google({ sub: 'g-2', email: 'same@gmail.com' });
  assert.deepEqual((await call('GET', '/me', null, linked.sid)).json, { email: 'same@gmail.com', hasPassword: true, hasGoogle: true });
  assert.equal((await google({ sub: 'g-3', email: 'same@gmail.com' })).to, '/#/google/taken');
  await join_('same@example.com');
  assert.equal((await google({ sub: 'g-4', email: 'same@example.com' })).to, '/#/google/taken');
  assert.equal((await google({ sub: 'g-4', email: 'same@example.com', hd: 'example.com' })).to, '/#/write');
});

test('위조됐거나 다른 곳에서 시작한 Google 로그인은 받지 않는다', async () => {
  const me = { sub: 'g-5', email: 'forged@gmail.com' };
  for (const bad of [{ iss: 'https://evil.example' }, { aud: 'other' }, { exp: 1 }, { nonce: 'x' }, { email_verified: false }]) {
    assert.equal((await google({ ...me, ...bad })).to, '/#/google/failed', JSON.stringify(bad));
  }
  assert.equal((await google(me, (x) => ({ ...x, cookie: 'google=other' }))).to, '/#/google/failed');
  assert.equal((await google(me, (x) => ({ ...x, cookie: 'a=b' }))).to, '/#/google/failed');
  assert.equal((await google(me, (x) => ({ ...x, state: 'x' }))).to, '/#/google/failed');
  assert.deepEqual((await call('GET', '/options')).json, { google: true, analytics: null });
  assert.equal(createGoogle({}), null);
});

test('설정에서 주소가 다른 Google 계정을 연결하고 끊는다', async () => {
  const link = (sub: string, sid: string) => google({ sub, email: `${sub}@gmail.com` }, undefined, sid);
  const [a, b] = [(await join_('link-a@example.com'))!, (await join_('link-b@example.com'))!];
  assert.equal((await link('g-10', a)).to, '/#/settings?google=linked');
  assert.equal((await link('g-10', a)).to, '/#/settings?google=linked', '같은 계정을 다시 골라도 괜찮다');
  const viaGoogle = await google({ sub: 'g-10', email: 'g-10@gmail.com' });
  assert.deepEqual((await call('GET', '/me', null, viaGoogle.sid)).json, { email: 'link-a@example.com', hasPassword: true, hasGoogle: true });

  assert.equal((await link('g-10', b)).to, '/#/settings?google=taken');
  assert.equal((await link('g-11', a)).to, '/#/settings?google=taken', '이미 연결된 계정을 말없이 바꾸지 않는다');
  assert.equal((await link('g-11', 'sid=nobody')).to, '/#/settings?google=failed');
  assert.equal((await call('GET', '/me', null, b)).json.hasGoogle, false);

  assert.equal((await call('DELETE', '/google', null, a)).status, 200);
  assert.equal((await google({ sub: 'g-10', email: 'g-10@gmail.com' })).to, '/#/google/join');
  assert.equal((await link('g-10', b)).to, '/#/settings?google=linked');
});

test('Google로만 가입한 계정은 비밀번호가 없으면 연결을 끊을 수 없다', async () => {
  const { joining } = await google({ sub: 'g-12', email: 'only@gmail.com' });
  const sid = (await call('POST', '/join', { agreed: true }, joining)).cookie;
  assert.equal((await call('DELETE', '/google', null, sid)).status, 400);
  assert.equal((await google({ sub: 'g-12', email: 'only@gmail.com' })).to, '/#/write');
});
