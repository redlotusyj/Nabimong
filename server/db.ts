import pg from 'pg';

export type Param = string | number | null | Buffer | string[];

export interface Queryable {
  query<T>(text: string, params?: Param[]): Promise<T[]>;
}
export interface Db extends Queryable {
  // fn 안에서는 반드시 넘겨받은 tx로 질의한다.
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

// Postgres의 text에는 NUL 문자를 넣을 수 없다.
export const clean = (params: Param[] = []): Param[] =>
  params.map((p) => (typeof p === 'string' ? p.replaceAll('\0', '') : p));

// Supabase 연결. 이름 붙은 prepared statement를 쓰지 않으므로 transaction pooler(6543)에서도 동작한다.
export function connectPostgres(connectionString: string, ca?: string): Db {
  const url = new URL(connectionString);
  // 주소의 sslmode가 아래 ssl 설정을 덮어쓰지 않게 한다.
  url.searchParams.delete('sslmode');
  const pool = new pg.Pool({
    connectionString: url.toString(),
    // 이 컴퓨터 안의 DB는 암호화하지 않는다. 인증서를 넣으면 상대가 정말 Supabase인지까지 확인하고, 없으면 암호화만 한다.
    ssl: url.hostname === 'localhost' ? false : ca ? { ca: ca.replaceAll('\\n', '\n'), rejectUnauthorized: true } : { rejectUnauthorized: false },
    max: 3,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  });
  pool.on('error', (e) => console.error('DB 연결 끊김:', e.message));
  return {
    query: async <T>(text: string, params?: Param[]) => (await pool.query(text, clean(params))).rows as T[],
    async transaction(fn) {
      const client = await pool.connect();
      let broken = false;
      try {
        await client.query('begin');
        const result = await fn({ query: async <T>(text: string, params?: Param[]) => (await client.query(text, clean(params))).rows as T[] });
        await client.query('commit');
        return result;
      } catch (e) {
        await client.query('rollback').catch(() => { broken = true; });
        throw e;
      } finally {
        client.release(broken);
      }
    },
    close: () => pool.end(),
  };
}
