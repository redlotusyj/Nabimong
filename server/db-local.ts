import { mkdirSync, readFileSync } from 'node:fs';
import { PGlite, type Transaction } from '@electric-sql/pglite';
import { clean, type Db, type Param } from './db.ts';

// 맥에서 쓰거나 테스트할 때의 DB. 따로 설치할 것 없이 Node 안에서 도는 진짜 Postgres라 SQL이 Supabase와 같다.
// dir을 주지 않으면 메모리에만 둔다. 같은 dir을 두 서버가 동시에 열면 안 된다.
export async function openLocalDb(dir?: string): Promise<Db> {
  if (dir) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lite = await PGlite.create(dir);
  await lite.exec(readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  const queryOn = (target: PGlite | Transaction) =>
    async <T>(text: string, params?: Param[]) => (await target.query<T>(text, clean(params))).rows;
  return {
    query: queryOn(lite),
    transaction: (fn) => lite.transaction((tx) => fn({ query: queryOn(tx) })),
    close: () => lite.close(),
  };
}
