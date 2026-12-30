import assert from 'node:assert/strict';
import { test } from 'node:test';

test('기기와 브라우저에 맞는 홈 화면 추가 방법을 고른다', async () => {
  Object.assign(globalThis, { addEventListener() {} });
  const path = '../web/install.ts';
  const { wayFor } = await import(path) as { wayFor(ua: string, touch: number, installed: boolean, canPrompt: boolean): string | null };
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 Version/26.1 Mobile/15E148 Safari/604.1';
  const galaxy = 'Mozilla/5.0 (Linux; Android 16; SM-S938N) AppleWebKit/537.36 Chrome/143.0.0.0 Mobile Safari/537.36';
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.1 Safari/605.1.15';
  assert.equal(wayFor(iphone, 5, false, false), 'ios');
  assert.equal(wayFor(mac, 5, false, false), 'ios', '아이패드');
  assert.equal(wayFor(mac, 0, false, false), null, '컴퓨터에서는 보이지 않는다');
  assert.equal(wayFor(galaxy, 5, false, true), 'button');
  assert.equal(wayFor(galaxy, 5, false, false), 'android');
  assert.equal(wayFor(`${iphone} KAKAOTALK 25.1.0`, 5, false, false), 'inapp');
  assert.equal(wayFor(`${galaxy} Instagram 400.0`, 5, false, true), 'inapp');
  assert.equal(wayFor(iphone, 5, true, false), null, '이미 추가했으면 보이지 않는다');
});
