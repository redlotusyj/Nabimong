import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpError } from './auth.js';
import { transaction } from './db.js';

const KINDS = ['good', 'normal', 'nightmare'];
const MAX_IMAGES = 8;

function imageType(buf) {
  if (buf.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (buf.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  throw new HttpError(415, 'JPG, PNG, WebP 이미지만 붙일 수 있어요.');
}

export function validDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(+d) && d.toISOString().slice(0, 10) === s;
}

export function parseTags(value) {
  const seen = new Map();
  for (const raw of Array.isArray(value) ? value : []) {
    const tag = String(raw).normalize('NFC').replace(/^[#\s]+/, '').trim().slice(0, 30);
    if (tag && !seen.has(tag.toLowerCase())) seen.set(tag.toLowerCase(), tag);
  }
  return [...seen.values()].slice(0, 20);
}

function parseDream(body) {
  const content = String(body.content ?? '').normalize('NFC').trim();
  const images = [...new Set(Array.isArray(body.images) ? body.images.map(String) : [])];
  if (!content && !images.length) throw new HttpError(400, '꿈 내용이나 그림을 남겨 주세요.');
  if (content.length > 20_000) throw new HttpError(400, '꿈 내용은 2만 자까지 적을 수 있어요.');
  if (images.length > MAX_IMAGES) throw new HttpError(400, `이미지는 ${MAX_IMAGES}장까지 붙일 수 있어요.`);
  if (!validDate(body.date)) throw new HttpError(400, '날짜를 다시 확인해 주세요.');
  if (!KINDS.includes(body.kind)) throw new HttpError(400, '꿈의 종류를 골라 주세요.');
  const scale = (v) => {
    if (v == null) return null;
    if (!Number.isInteger(v) || v < 1 || v > 5) throw new HttpError(400, '컨디션 값을 다시 골라 주세요.');
    return v;
  };
  return {
    content, images, date: body.date, kind: body.kind,
    mood: scale(body.mood), body: scale(body.body),
    note: String(body.conditionNote ?? '').normalize('NFC').trim().slice(0, 500),
    tags: parseTags(body.tags),
  };
}

export function createDreams(db, dataDir) {
  const fileOf = (id) => join(dataDir, 'uploads', id);
  const removeFiles = (ids) => ids.forEach((id) => rmSync(fileOf(id), { force: true }));

  function hydrate(row) {
    return {
      id: row.id, date: row.date, kind: row.kind, content: row.content,
      mood: row.mood, body: row.body, conditionNote: row.condition_note,
      tags: db.prepare('SELECT tag FROM dream_tags WHERE dream_id = ? ORDER BY position').all(row.id).map((r) => r.tag),
      images: db.prepare('SELECT id FROM images WHERE dream_id = ? ORDER BY position').all(row.id).map((r) => r.id),
    };
  }

  function get(userId, id) {
    const row = db.prepare('SELECT * FROM dreams WHERE id = ? AND user_id = ?').get(id, userId);
    if (!row) throw new HttpError(404, '꿈을 찾을 수 없어요.');
    return hydrate(row);
  }

  function save(userId, id, body) {
    const d = parseDream(body);
    const now = Date.now();
    const { savedId, dropped } = transaction(db, () => {
      let savedId = id;
      if (id) {
        get(userId, id);
        db.prepare(`UPDATE dreams SET date=?, kind=?, content=?, mood=?, body=?, condition_note=?, updated_at=?
                    WHERE id=?`).run(d.date, d.kind, d.content, d.mood, d.body, d.note, now, id);
        db.prepare('DELETE FROM dream_tags WHERE dream_id = ?').run(id);
      } else {
        savedId = Number(db.prepare(`INSERT INTO dreams
          (user_id, date, kind, content, mood, body, condition_note, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(userId, d.date, d.kind, d.content, d.mood, d.body, d.note, now, now).lastInsertRowid);
      }
      d.tags.forEach((tag, i) => db.prepare('INSERT INTO dream_tags VALUES (?, ?, ?)').run(savedId, tag, i));
      const dropped = db.prepare('SELECT id FROM images WHERE dream_id = ?').all(savedId)
        .map((r) => r.id).filter((x) => !d.images.includes(x));
      dropped.forEach((x) => db.prepare('DELETE FROM images WHERE id = ?').run(x));
      d.images.forEach((x, i) => {
        const r = db.prepare(`UPDATE images SET dream_id = ?, position = ?
          WHERE id = ? AND user_id = ? AND (dream_id IS NULL OR dream_id = ?)`).run(savedId, i, x, userId, savedId);
        if (!r.changes) throw new HttpError(400, '이미지를 찾을 수 없어요. 다시 붙여 주세요.');
      });
      return { savedId, dropped };
    });
    removeFiles(dropped);
    return get(userId, savedId);
  }

  function remove(userId, id) {
    const { images } = get(userId, id);
    db.prepare('DELETE FROM dreams WHERE id = ?').run(id);
    removeFiles(images);
  }

  // month: 달력 한 달치 / q: 내용·컨디션 메모·태그 검색(띄어 쓴 단어 모두 포함) / tag: 정확한 태그 / kind
  function list(userId, { month, q, tag, kind }) {
    const where = ['d.user_id = ?'];
    const args = [userId];
    if (month) {
      if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpError(400, '달을 다시 확인해 주세요.');
      where.push('d.date LIKE ?');
      args.push(`${month}-%`);
    }
    if (kind) { where.push('d.kind = ?'); args.push(kind); }
    if (tag) {
      where.push('EXISTS (SELECT 1 FROM dream_tags t WHERE t.dream_id = d.id AND t.tag = ?)');
      args.push(tag.normalize('NFC'));
    }
    for (const word of (q ?? '').normalize('NFC').split(/\s+/).filter(Boolean).slice(0, 10)) {
      const like = `%${word.replace(/^#/, '').replace(/[\\%_]/g, '\\$&')}%`;
      where.push(`(d.content LIKE ? ESCAPE '\\' OR d.condition_note LIKE ? ESCAPE '\\' OR EXISTS
        (SELECT 1 FROM dream_tags t WHERE t.dream_id = d.id AND t.tag LIKE ? ESCAPE '\\'))`);
      args.push(like, like, like);
    }
    return db.prepare(`SELECT d.* FROM dreams d WHERE ${where.join(' AND ')}
      ORDER BY d.date DESC, d.id DESC LIMIT 500`).all(...args).map(hydrate);
  }

  const tags = (userId) => db.prepare(`SELECT t.tag, COUNT(*) AS count FROM dream_tags t
    JOIN dreams d ON d.id = t.dream_id WHERE d.user_id = ?
    GROUP BY t.tag ORDER BY count DESC, t.tag LIMIT 100`).all(userId);

  function addImage(userId, buf) {
    const mime = imageType(buf);
    const stale = db.prepare('SELECT id FROM images WHERE dream_id IS NULL AND created_at < ?')
      .all(Date.now() - 7 * 86_400_000).map((r) => r.id);
    stale.forEach((x) => db.prepare('DELETE FROM images WHERE id = ?').run(x));
    removeFiles(stale);
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM images WHERE user_id = ? AND dream_id IS NULL').get(userId);
    if (n >= 100) throw new HttpError(429, '저장하지 않은 이미지가 너무 많아요.');
    const id = randomUUID();
    writeFileSync(fileOf(id), buf, { mode: 0o600 });
    db.prepare('INSERT INTO images (id, user_id, mime, created_at) VALUES (?, ?, ?, ?)').run(id, userId, mime, Date.now());
    return { id };
  }

  function readImage(userId, id) {
    const row = db.prepare('SELECT * FROM images WHERE id = ? AND user_id = ?').get(id, userId);
    if (!row) throw new HttpError(404, '이미지를 찾을 수 없어요.');
    return { mime: row.mime, data: readFileSync(fileOf(row.id)) };
  }

  return { get, save, remove, list, tags, addImage, readImage };
}
