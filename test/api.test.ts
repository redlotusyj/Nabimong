import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from '../server/app.ts';
import type { Mail } from '../server/mail.ts';
import type { DreamInput } from '../shared/types.d.ts';

const dataDir = mkdtempSync(join(tmpdir(), 'dream-'));
const mails: Mail[] = [];
const lastCode = () => mails.at(-1)?.code ?? '';
let server: Server;
let base: string;
before(async () => {
  server = createApp({ dataDir, mailer: { live: true, send: async (m) => { mails.push(m); } } });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  rmSync(dataDir, { recursive: true });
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
  const { json } = await call('POST', '/signup', { email, password });
  return (await call('POST', '/verify', { token: json.token, code: lastCode() })).cookie;
}
const dream = (x: Partial<DreamInput> = {}) => ({ date: '2026-12-24', kind: 'normal', content: '꿈', ...x });
const png = Uint8Array.from(Buffer.from('89504e470d0a1a0a00', 'hex'));

test('인증해야 가입되고, 같은 이메일은 대소문자가 달라도 거절한다', async () => {
  const { json } = await call('POST', '/signup', { email: 'a@example.com', password: 'password-1' });
  assert.equal((await call('POST', '/login', { email: 'a@example.com', password: 'password-1' })).status, 401);
  const code = lastCode();
  const wrong = code === '000000' ? '000001' : '000000';
  assert.equal((await call('POST', '/verify', { token: json.token, code: wrong })).status, 400);
  assert.equal((await call('POST', '/verify', { token: json.token, code })).status, 200);
  assert.equal((await call('POST', '/signup', { email: 'A@Example.com', password: 'password-2' })).status, 409);
  assert.equal((await call('POST', '/login', { email: 'a@example.com', password: 'password-1' })).status, 200);
});

test('인증번호를 5번 틀리면 맞는 번호도 막는다', async () => {
  const { json } = await call('POST', '/signup', { email: 'brute@example.com', password: 'password-1' });
  const code = lastCode();
  for (let i = 0; i < 5; i++) await call('POST', '/verify', { token: json.token, code: 'x' });
  assert.equal((await call('POST', '/verify', { token: json.token, code })).status, 410);
});

test('비밀번호 재설정은 인증 후 적용되고 기존 로그인을 끊는다', async () => {
  const old = await join_('reset@example.com');
  const { json } = await call('POST', '/reset', { email: 'reset@example.com', password: 'password-new' });
  assert.equal((await call('GET', '/me', null, old)).status, 200);
  await call('POST', '/verify', { token: json.token, code: lastCode() });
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
  assert.deepEqual(readdirSync(join(dataDir, 'uploads')), []);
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
