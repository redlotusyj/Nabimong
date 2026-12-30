import { randomUUID } from 'node:crypto';
import type { Dream, DreamInput, Kind, TagCount } from '../shared/types.d.ts';
import { HttpError, type JsonBody } from './auth.ts';
import type { Db, Param, Queryable } from './db.ts';

const KINDS: readonly Kind[] = ['good', 'normal', 'nightmare'];
const isKind = (v: unknown): v is Kind => (KINDS as readonly unknown[]).includes(v);
const MAX_IMAGES = 8;

interface DreamRow {
  id: number;
  createdAt: string;
  date: string;
  kind: Kind;
  content: string;
  mood: number | null;
  body: number | null;
  condition_note: string;
  tags: string[];
  images: string[];
}
export interface DreamFilter {
  month?: string;
  q?: string;
  tag?: string;
  kind?: string;
}

function imageType(buf: Buffer): string {
  if (buf.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (buf.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  throw new HttpError(415, 'JPG, PNG, WebP 이미지만 붙일 수 있어요.');
}

export function validDate(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(+d) && d.toISOString().slice(0, 10) === s;
}

export function parseTags(value: unknown): string[] {
  const seen = new Map<string, string>();
  for (const raw of Array.isArray(value) ? value : []) {
    const tag = String(raw).normalize('NFC').replace(/^[#\s]+/, '').trim().slice(0, 30);
    if (tag && !seen.has(tag.toLowerCase())) seen.set(tag.toLowerCase(), tag);
  }
  return [...seen.values()].slice(0, 20);
}

function parseDream(body: JsonBody): DreamInput {
  const content = String(body.content ?? '').normalize('NFC').trim();
  const images = [...new Set(Array.isArray(body.images) ? body.images.map(String) : [])];
  if (!content && !images.length) throw new HttpError(400, '꿈 내용이나 그림을 남겨 주세요.');
  if (content.length > 20_000) throw new HttpError(400, '꿈 내용은 2만 자까지 적을 수 있어요.');
  if (images.length > MAX_IMAGES) throw new HttpError(400, `이미지는 ${MAX_IMAGES}장까지 붙일 수 있어요.`);
  if (!validDate(body.date)) throw new HttpError(400, '날짜를 다시 확인해 주세요.');
  if (!isKind(body.kind)) throw new HttpError(400, '꿈의 종류를 골라 주세요.');
  const scale = (v: unknown): number | null => {
    if (v == null) return null;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 5) throw new HttpError(400, '컨디션 값을 다시 골라 주세요.');
    return v;
  };
  return {
    content, images, date: body.date, kind: body.kind,
    mood: scale(body.mood), body: scale(body.body),
    conditionNote: String(body.conditionNote ?? '').normalize('NFC').trim().slice(0, 500),
    tags: parseTags(body.tags),
  };
}

const SELECT = `select d.id, d.date, d.kind, d.content, d.mood, d.body, d.condition_note, to_json(d.created_at) as "createdAt",
  coalesce((select json_agg(t.tag order by t.position) from dream_tags t where t.dream_id = d.id), '[]') as tags,
  coalesce((select json_agg(i.id order by i.position) from images i where i.dream_id = d.id), '[]') as images
  from dreams d`;

const toDream = ({ condition_note, ...row }: DreamRow): Dream => ({ ...row, conditionNote: condition_note });

export function createDreams(db: Db) {
  async function find(q: Queryable, userId: number, id: number): Promise<Dream> {
    const [row] = await q.query<DreamRow>(`${SELECT} where d.id = $1 and d.user_id = $2`, [id, userId]);
    if (!row) throw new HttpError(404, '꿈을 찾을 수 없어요.');
    return toDream(row);
  }
  const get = (userId: number, id: number) => find(db, userId, id);

  function save(userId: number, id: number | null, body: JsonBody): Promise<Dream> {
    const d = parseDream(body);
    const values: Param[] = [userId, d.date, d.kind, d.content, d.mood, d.body, d.conditionNote];
    return db.transaction(async (tx) => {
      const [saved] = id
        ? await tx.query<{ id: number }>(`update dreams set date = $2, kind = $3, content = $4, mood = $5, body = $6,
            condition_note = $7, updated_at = now() where user_id = $1 and id = $8 returning id`, [...values, id])
        : await tx.query<{ id: number }>(`insert into dreams (user_id, date, kind, content, mood, body, condition_note)
            values ($1, $2, $3, $4, $5, $6, $7) returning id`, values);
      if (!saved) throw new HttpError(404, '꿈을 찾을 수 없어요.');
      await tx.query('delete from dream_tags where dream_id = $1', [saved.id]);
      await tx.query(`insert into dream_tags (dream_id, position, tag)
        select $1::int, x.n, x.tag from unnest($2::text[]) with ordinality as x(tag, n)`, [saved.id, d.tags]);
      await tx.query('delete from images where dream_id = $1 and id <> all($2::text[])', [saved.id, d.images]);
      const attached = await tx.query(`update images i set dream_id = $1::int, position = x.n
        from unnest($2::text[]) with ordinality as x(id, n)
        where i.id = x.id and i.user_id = $3 and (i.dream_id is null or i.dream_id = $1::int) returning i.id`,
      [saved.id, d.images, userId]);
      if (attached.length !== d.images.length) throw new HttpError(400, '이미지를 찾을 수 없어요. 다시 붙여 주세요.');
      return find(tx, userId, saved.id);
    });
  }

  async function remove(userId: number, id: number): Promise<void> {
    const gone = await db.query('delete from dreams where id = $1 and user_id = $2 returning id', [id, userId]);
    if (!gone.length) throw new HttpError(404, '꿈을 찾을 수 없어요.');
  }

  // month: 달력 한 달치 / q: 내용·컨디션 메모·태그 검색(띄어 쓴 단어 모두 포함) / tag: 정확한 태그 / kind
  async function list(userId: number, { month, q, tag, kind }: DreamFilter): Promise<Dream[]> {
    const args: Param[] = [];
    const arg = (value: Param) => `$${args.push(value)}`;
    const where = [`d.user_id = ${arg(userId)}`];
    if (month) {
      if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpError(400, '달을 다시 확인해 주세요.');
      where.push(`d.date like ${arg(`${month}-%`)}`);
    }
    if (kind) where.push(`d.kind = ${arg(kind)}`);
    if (tag) {
      where.push(`exists (select 1 from dream_tags t where t.dream_id = d.id and lower(t.tag) = lower(${arg(tag.normalize('NFC'))}))`);
    }
    for (const word of (q ?? '').normalize('NFC').split(/\s+/).filter(Boolean).slice(0, 10)) {
      const like = arg(`%${word.replace(/^#/, '').replace(/[\\%_]/g, '\\$&')}%`);
      where.push(`(d.content ilike ${like} or d.condition_note ilike ${like} or exists
        (select 1 from dream_tags t where t.dream_id = d.id and t.tag ilike ${like}))`);
    }
    const rows = await db.query<DreamRow>(`${SELECT} where ${where.join(' and ')} order by d.date desc, d.id desc limit 500`, args);
    return rows.map(toDream);
  }

  const tags = (userId: number) => db.query<TagCount>(`select min(t.tag) as tag, count(*)::int as count
    from dream_tags t join dreams d on d.id = t.dream_id where d.user_id = $1
    group by lower(t.tag) order by count desc, tag limit 100`, [userId]);

  async function addImage(userId: number, buf: Buffer): Promise<{ id: string }> {
    const mime = imageType(buf);
    // 올리기만 하고 일주일 넘게 저장하지 않은 이미지는 지운다.
    await db.query("delete from images where user_id = $1 and dream_id is null and created_at < now() - interval '7 days'", [userId]);
    const [{ n }] = await db.query<{ n: number }>('select count(*)::int as n from images where user_id = $1 and dream_id is null', [userId]);
    if (n >= 100) throw new HttpError(429, '저장하지 않은 이미지가 너무 많아요.');
    const id = randomUUID();
    await db.query('insert into images (id, user_id, mime, data) values ($1, $2, $3, $4)', [id, userId, mime, buf]);
    return { id };
  }

  async function readImage(userId: number, id: string): Promise<{ mime: string; data: Uint8Array }> {
    const [row] = await db.query<{ mime: string; data: Uint8Array }>('select mime, data from images where id = $1 and user_id = $2', [id, userId]);
    if (!row) throw new HttpError(404, '이미지를 찾을 수 없어요.');
    return row;
  }

  return { get, save, remove, list, tags, addImage, readImage };
}
