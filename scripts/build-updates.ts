// CHANGELOG.md를 설정 화면의 업데이트 기록(public/updates.json)으로 바꾼다. 기록은 CHANGELOG.md에만 적는다.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Update } from '../shared/types.d.ts';

export function readUpdates(markdown: string): Update[] {
  return markdown.split(/^## /m).slice(1).map((part) => {
    const [title, ...lines] = part.trim().split('\n');
    const found = /^(\d+\.\d+\.\d+) \((\d{4}-\d{2}-\d{2})\)$/.exec(title);
    if (!found) throw new Error(`CHANGELOG.md의 버전 제목을 "1.2.3 (2027-01-31)" 모양으로 적어 주세요: ${title}`);
    const changes = lines.map((line) => line.replace(/^- /, '').trim()).filter(Boolean);
    return { version: found[1], date: found[2], changes };
  });
}

if (import.meta.main) {
  const root = join(import.meta.dirname, '..');
  const updates = readUpdates(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'));
  writeFileSync(join(root, 'public/updates.json'), JSON.stringify(updates));
}
