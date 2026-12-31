import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { renderEntry, renderIndex, renderSitemap, SITE } from '../scripts/build-dictionary.ts';
import type { Entry } from '../server/interpret.ts';
import { staticName } from '../server/local.ts';

const entries = JSON.parse(readFileSync(new URL('../dictionary/dreams.json', import.meta.url), 'utf8')) as Entry[];

test('해몽마다 주소로 쓸 수 있는 id가 하나씩 있다', () => {
  const ids = entries.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^[a-z][a-z0-9-]*$/);
  assert.ok(!ids.includes('index'), 'index는 사전 첫 화면의 파일 이름이다');
});

test('해몽 페이지에 풀이, 상황별 풀이, 다른 해몽으로 가는 길이 들어간다', () => {
  const at = entries.findIndex((e) => e.id === 'snake');
  const html = renderEntry(entries, at);
  assert.match(html, /<title>뱀이 나오는 꿈 해몽 \| 나비몽<\/title>/);
  assert.ok(html.includes(`<link rel="canonical" href="${SITE}/dream/snake">`));
  assert.ok(html.includes(entries[at].text));
  for (const v of entries[at].variants!) assert.ok(html.includes(v.title) && html.includes(v.text));
  assert.ok(html.includes('구렁이'));
  assert.equal(html.match(/<li><a href="\/dream\/[\w-]+">/g)?.length, 6);
  assert.ok(!html.includes('href="/dream/snake"'), '자기 자신은 권하지 않는다');
});

test('사전에 적은 글자가 HTML로 해석되지 않는다', () => {
  const odd: Entry = { id: 'odd', title: '<b>"꿈" & 꿈', tone: 'neutral', text: "<script>alert('x')</script>", nouns: ['<i>'] };
  for (const html of [renderEntry([odd, ...entries], 0), renderIndex([odd])]) {
    assert.ok(!/<b>|<i>|<script>alert/.test(html));
    assert.ok(html.includes('&lt;b&gt;&quot;꿈&quot; &amp; 꿈'));
  }
});

test('목록과 사이트맵에 모든 해몽이 들어간다', () => {
  const index = renderIndex(entries);
  const sitemap = renderSitemap(entries);
  for (const { id } of entries) {
    assert.ok(index.includes(`href="/dream/${id}"`));
    assert.ok(sitemap.includes(`<loc>${SITE}/dream/${id}</loc>`));
  }
  assert.ok(sitemap.includes(`<loc>${SITE}/dream</loc>`));
});

test('해몽 사전 주소를 파일로 바꾸고, 폴더 밖으로는 나가지 않는다', () => {
  assert.equal(staticName('/'), 'index.html');
  assert.equal(staticName('/style.css'), 'style.css');
  assert.equal(staticName('/dream'), 'dream/index.html');
  assert.equal(staticName('/dream/'), 'dream/index.html');
  assert.equal(staticName('/dream/snake'), 'dream/snake.html');
  for (const bad of ['/dream/../index.html', '/dream/a/b', '/../.env', '/.env', '/data/pg', '/dream/snake.html/x']) assert.equal(staticName(bad), null, bad);
});
