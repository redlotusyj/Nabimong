import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { readUpdates } from '../scripts/build-updates.ts';

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

test('업데이트 기록의 맨 위 버전이 package.json과 같다', () => {
  const updates = readUpdates(read('CHANGELOG.md'));
  assert.equal(updates[0].version, JSON.parse(read('package.json')).version);
  assert.ok(updates.every((u) => u.changes.length > 0));
});

test('버전 제목이 잘못되면 알려 준다', () => {
  assert.deepEqual(readUpdates('# 기록\n\n- 안내\n\n## 1.0.1 (2027-01-02)\n\n- 고침\n'), [{ version: '1.0.1', date: '2027-01-02', changes: ['고침'] }]);
  assert.throws(() => readUpdates('## 1.0\n\n- 고침\n'), /버전 제목/);
});
