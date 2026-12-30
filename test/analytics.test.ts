import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ANALYTICS_FROM, createAnalytics } from '../server/analytics.ts';

test('측정 ID는 방침 시행일부터, 형식이 맞을 때만 알려 준다', () => {
  const at = (id: string | undefined, now: number) => createAnalytics({ GA_MEASUREMENT_ID: id }, () => now)();
  assert.equal(at('G-ABC123', ANALYTICS_FROM - 1), null);
  assert.equal(at(' G-ABC123 ', ANALYTICS_FROM), 'G-ABC123');
  assert.equal(at(undefined, ANALYTICS_FROM), null);
  assert.equal(at('G-1"><script>', ANALYTICS_FROM), null);
});

// 브라우저 대신 필요한 만큼만 흉내 낸다. 동의하기 전에는 아무것도 보내지 않아야 한다.
test('동의한 뒤에만, 주소 대신 화면 이름을 보낸다', async () => {
  const store = new Map<string, string>();
  const scripts: string[] = [];
  const element = () => ({ attrs: {} as Record<string, string>, setAttribute(k: string, v: string) { this.attrs[k] = v; }, addEventListener() {}, append() {} });
  const win: { dataLayer?: ArrayLike<unknown>[] } & Record<string, unknown> = {};
  Object.assign(globalThis, {
    window: win, Node: class {},
    location: { origin: 'https://nabimong.kr', hostname: 'nabimong.kr', search: '?utm_source=insta&q=비밀', hash: '#/search?q=비밀' },
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
    document: {
      cookie: '', referrer: '', createElement: element, getElementById: () => null, body: { append() {} },
      head: { append: (s: { attrs: Record<string, string> }) => scripts.push(s.attrs.src) },
    },
  });
  // 브라우저 코드는 web/tsconfig.json이 검사하므로, 여기서는 타입을 따라가지 않게 경로를 변수로 둔다.
  const path = '../web/analytics.ts';
  const a = await import(path) as {
    setUpAnalytics(id: string): void; allowAnalytics(yes: boolean): void; showScreen(name: string): void; track(name: string): void;
  };
  a.setUpAnalytics('G-TEST');
  a.showScreen('search');
  a.track('dream_save');
  assert.equal(win.dataLayer, undefined);
  assert.equal(scripts.length, 0);

  a.allowAnalytics(true);
  a.track('dream_save');
  a.showScreen('dream');
  const sent = () => (win.dataLayer ?? []).map((x) => Array.from(x));
  const events = sent().filter((x) => x[0] === 'event');
  assert.deepEqual(events.map((x) => x[1]), ['page_view', 'dream_save', 'page_view']);
  assert.equal((events[0][2] as { page_location: string }).page_location, 'https://nabimong.kr/search?utm_source=insta');
  assert.equal((events[2][2] as { page_location: string }).page_location, 'https://nabimong.kr/dream');
  assert.ok(!JSON.stringify(sent()).includes('비밀'), '검색어를 보내지 않는다');
  assert.equal(scripts.length, 1);

  const before = events.length;
  a.allowAnalytics(false);
  a.track('dream_save');
  assert.equal(sent().filter((x) => x[0] === 'event').length, before, '동의를 거두면 멈춘다');
  assert.equal(win['ga-disable-G-TEST'], true);
});
