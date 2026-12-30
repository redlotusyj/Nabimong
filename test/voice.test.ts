import test from 'node:test';
import assert from 'node:assert/strict';
import { listen, type Recognition, type VoiceEnd } from '../web/voice.ts';

function setup() {
  const recs: (Recognition & { aborted?: boolean })[] = [];
  const texts: string[] = [];
  const ends: VoiceEnd[] = [];
  const create = () => {
    const r: Recognition & { aborted?: boolean } = {
      lang: '', continuous: false, interimResults: false, onresult: null, onerror: null, onend: null,
      start() {}, stop() { r.onend?.(); }, abort() { r.aborted = true; r.onend?.(); },
    };
    recs.push(r);
    return r;
  };
  const voice = listen(create, true, (t) => texts.push(t), (w) => ends.push(w));
  const say = (...parts: string[]) => recs.at(-1)!.onresult!({ results: parts.map((transcript) => [{ transcript }]) });
  return { recs, texts, ends, voice, say };
}

test('듣는 중에 고쳐진 말은 겹치지 않고, 쉬었다 말해도 이어서 적는다', () => {
  const { recs, texts, ends, voice, say } = setup();
  say('바다');
  say('바다에서');
  say('바다에서', ' 돼지를');
  recs[0].onend!();
  assert.equal(recs.length, 2);
  say('만났다');
  voice.stop();
  assert.deepEqual(texts, ['바다', '바다에서', '바다에서 돼지를', '바다에서 돼지를 만났다']);
  assert.deepEqual(ends, ['stopped']);
});

test('두 번 내리 조용하면 멈춘다', () => {
  const { recs, ends } = setup();
  for (let i = 0; i < 2; i++) { recs[i].onerror!({ error: 'no-speech' }); recs[i].onend!(); }
  assert.equal(recs.length, 2);
  assert.deepEqual(ends, ['silent']);
});

test('마이크를 막았거나 인터넷이 끊기면 다시 듣지 않고 이유를 알린다', () => {
  for (const [error, why] of [['not-allowed', 'blocked'], ['service-not-allowed', 'blocked'], ['network', 'offline']]) {
    const { recs, ends } = setup();
    recs[0].onerror!({ error });
    recs[0].onend!();
    assert.equal(recs.length, 1);
    assert.deepEqual(ends, [why]);
  }
});

test('화면을 떠나면 마이크를 끄고 더 적지 않는다', () => {
  const { recs, texts, ends, voice, say } = setup();
  voice.cancel();
  say('늦게 온 말');
  assert.equal(recs[0].aborted, true);
  assert.deepEqual([texts, ends, recs.length], [[], [], 1]);
});
