import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { interpret, type Entry } from '../server/interpret.ts';

const ids = (text: string, tags?: string[]) => interpret(text, tags).map((r) => r.id);

test('조사가 붙은 키워드와 상황별 풀이를 찾는다', () => {
  assert.equal(interpret('큰 뱀에게 물렸다')[0].title, '뱀에게 물리는 꿈');
  assert.equal(interpret('돼지가 집으로 들어왔다.')[0].title, '돼지가 집에 들어오는 꿈');
  assert.equal(interpret('검은고양이를 봤다')[0].id, 'cat');
  assert.equal(interpret('갑자기 이가 우수수 빠졌다')[0].id, 'teeth');
  assert.deepEqual(ids('괴물한테 쫓겼다').sort(), ['chase', 'ghost']);
});

test('글자만 겹치는 다른 단어는 찾지 않는다', () => {
  assert.deepEqual(ids('선물을 받고 물건을 정리했다'), []);
  assert.deepEqual(ids('피로가 쌓였고 피해를 봤다'), []);
  assert.deepEqual(ids('의자 세 개가 있었다'), []);
  assert.deepEqual(ids('그의 말이 이상하고 소리가 컸다'), []);
  assert.deepEqual(ids('용도를 몰라서 비교했다'), []);
  assert.deepEqual(ids('불을 껐다'), []);
  for (const t of ['별로 안 무서웠다', '감도 안 잡혔다', '총 세 명이었다', '불만 가득한 얼굴', '검은 그림자', '범인 같았다', '개인 공간', '춤을 배우는 중', '눈이 아팠다']) {
    assert.deepEqual(ids(t), [], t);
  }
  assert.deepEqual(ids('눈이 펑펑 내렸다'), ['snow']);
  assert.equal(interpret('비행기가 추락했다')[0].title, '비행기가 추락하는 꿈');
});

test('태그로도 찾고, 상황 풀이는 같은 문장일 때만 쓴다', () => {
  assert.deepEqual(ids('이상한 기분이었다', ['호랑이']), ['tiger']);
  assert.equal(interpret('뱀을 봤다. 모기에 물렸다.').find((r) => r.id === 'snake')?.title, '뱀이 나오는 꿈');
});

test('사전 형식이 올바르다', () => {
  const dict = JSON.parse(readFileSync(new URL('../dictionary/dreams.json', import.meta.url), 'utf8')) as Entry[];
  assert.equal(new Set(dict.map((e) => e.id)).size, dict.length);
  for (const e of dict) {
    assert.ok(e.title && e.text && ['good', 'neutral', 'bad'].includes(e.tone), e.id);
    assert.ok(e.nouns || e.stems || e.phrases, e.id);
    for (const p of [...(e.phrases ?? []), e.not ?? '', ...(e.variants ?? []).map((v) => v.when)]) new RegExp(p);
  }
});

test('연예인은 성씨의 조상신으로 풀이한다', () => {
  const title = (t: string) => interpret(t).find((r) => r.id === 'celebrity')?.title ?? null;
  for (const [text, name, surname] of [
    ['유재석이랑 밥을 먹었다', '유재석', '유'], ['아이유가 노래했다', '아이유', '이'], ['가수 비가 춤췄다', '비', '정'],
    ['배우 김다미가 나왔다', '김다미', '김'], ['마동석한테 쫓겼다', '마동석', '이'],
  ]) assert.equal(title(text), `연예인 ${name}, ${surname}씨 조상신이 나오는 꿈`);
  for (const t of ['연예인이 나왔다', '연예인 나왔다', '배우 이야기를 했다', '가수 이름이 생각 안 난다', '가수 공연을 봤다', '배우 한명이 왔다']) {
    assert.equal(title(t), '연예인이 나오는 꿈', t);
  }
  for (const t of ['비가 왔다', '사진을 공유했다', '하하 웃는 소리']) assert.equal(title(t), null, t);
});

test('부모님, 친척, 아는 사람은 조상으로 한 번만 풀이한다', () => {
  const people: [string, string][] = [['엄마가 나왔다', 'parents'], ['큰아버지를 만났다', 'relatives'], ['작은 엄마가 왔다', 'relatives'], ['이모랑 걸었다', 'relatives'],
    ['친구랑 놀았다', 'acquaintance'], ['아는 사람이 나왔다', 'acquaintance'], ['아는 언니를 봤다', 'acquaintance']];
  for (const [t, id] of people) {
    assert.deepEqual(ids(t), [id], t);
    assert.match(interpret(t)[0].text, /조상/);
  }
  assert.deepEqual(ids('엄마랑 이모랑 친구가 나왔다'), ['parents']);
  assert.deepEqual(ids('모르는 사람이 서 있었다'), []);
  assert.deepEqual(ids('모르는 할머니가 서 있었다'), []);
});

test('두 번 이상 나온 해몽만 많이 나온 순서로 센다', async () => {
  const { frequent } = await import('../server/interpret.ts');
  const dream = (content: string, tags: string[] = []) => ({ content, tags });
  const found = frequent([
    dream('뱀에게 물렸다. 뱀이 또 나왔다'), dream('뱀이 나왔다'), dream('', ['뱀']),
    dream('이가 빠졌다'), dream('앞니가 흔들렸다'), dream('돼지를 봤다'), dream('아무 일도 없었다'),
  ]);
  assert.deepEqual(found, [{ id: 'snake', title: '뱀이 나오는 꿈', count: 3 }, { id: 'teeth', title: '이가 빠지는 꿈', count: 2 }]);
  assert.deepEqual(frequent([]), []);
});
