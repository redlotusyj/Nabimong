// CHANGELOG.md에서 한 버전의 내용을 GitHub 릴리스 설명으로 출력한다. 예: node scripts/release-notes.ts 1.2.0
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readUpdates } from './build-updates.ts';

const version = process.argv[2];
const update = readUpdates(readFileSync(join(import.meta.dirname, '../CHANGELOG.md'), 'utf8')).find((u) => u.version === version);
if (!update) throw new Error(`CHANGELOG.md에 ${version} 버전이 없어요.`);
console.log([...update.changes.map((text) => `- ${text}`), '', '[나비몽 열기](https://nabimong.kr)'].join('\n'));
