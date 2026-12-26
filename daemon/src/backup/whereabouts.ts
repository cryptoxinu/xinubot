import type { SqlDriver } from '../store/driver.ts';

/** What the owner knows a file as. The words of the owner in it stay where the talk itself is. */
export interface Whereabouts {
  sha256: string;
  kind: 'picture' | 'file';
  /** When it came. */
  at: number;
  /** The talk that it stands in; null: it belongs to no message. */
  thread: string | null;
  talk: string | null;
  name: string | null;
  /** It could not be read just now, and may well be whole. Absent: it is damaged, or gone. */
  unread?: true;
}

export function whereaboutsIn(db: Pick<SqlDriver, 'prepare'>, files: readonly string[]): Whereabouts[] {
  const row = db.prepare('SELECT media_type, created_at FROM blobs WHERE sha256 = ?');
  const onCard = db.prepare(
    `SELECT c.thread_id, c.created_at, t.title, json_extract(c.body, '$.name') AS name
     FROM cards c JOIN threads t ON t.id = c.thread_id
     WHERE c.kind = 'file' AND json_extract(c.body, '$.blob') = ? ORDER BY c.created_at DESC LIMIT 1`,
  );
  const said = db.prepare(
    `SELECT m.thread_id, m.created_at, t.title,
       (SELECT json_extract(b.value, '$.name') FROM json_each(m.blocks) b
        WHERE json_extract(b.value, '$.blob') = ?1) AS name
     FROM messages m JOIN threads t ON t.id = m.thread_id
     WHERE instr(m.blocks, ?1) > 0 ORDER BY m.created_at DESC LIMIT 1`,
  );
  return files.map((sha256) => {
    const about = row.get([sha256]);
    const m = said.get([sha256]) ?? onCard.get([sha256]);
    const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
    return {
      ...{ sha256, kind: String(about?.['media_type']).startsWith('image/') ? 'picture' : 'file' },
      at: Number(m?.['created_at'] ?? about?.['created_at'] ?? 0),
      ...{ thread: text(m?.['thread_id']), talk: text(m?.['title']), name: text(m?.['name']) },
    };
  });
}

export const dayInWords = (at: number, zone: string): string =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: zone }).format(at);

/** `the picture of 3 December`, `2 pictures and a file`. */
export function inWords(files: readonly Pick<Whereabouts, 'kind' | 'at'>[], zone: string): string {
  const [first] = files;
  if (files.length === 1 && first !== undefined) return `the ${first.kind} of ${dayInWords(first.at, zone)}`;
  const count = (kind: Whereabouts['kind']): string[] => {
    const n = files.filter((f) => f.kind === kind).length;
    return n === 0 ? [] : [n === 1 ? `a ${kind}` : `${n} ${kind}s`];
  };
  return [...count('picture'), ...count('file')].join(' and ');
}
