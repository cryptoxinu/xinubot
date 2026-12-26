import type { FileCard, MessageBlock } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Store, Tx } from '../store/index.ts';

type Row = Record<string, unknown>;

/** Where the talks show a file: in these messages, and on these cards. */
export interface Shown {
  sha256: string;
  name: string | null;
  thread: string | null;
  messages: string[];
  cards: string[];
}

/** So many rows are looked at in one go, which takes a few milliseconds. */
const SLICE = 2000;

const IN_MESSAGES = `SELECT m.id, m.thread_id, m.created_at, json_extract(b.value, '$.blob') AS blob,
    json_extract(b.value, '$.name') AS name FROM messages m, json_each(m.blocks) b
  WHERE m.rowid > ? AND m.rowid <= ? AND instr(m.blocks, '"attachment"') > 0
    AND json_extract(b.value, '$.blob') IN (SELECT value FROM json_each(?))`;
const ON_CARDS = `SELECT id, thread_id, created_at, json_extract(body, '$.blob') AS blob,
    json_extract(body, '$.name') AS name FROM cards
  WHERE rowid > ? AND rowid <= ? AND kind = 'file'
    AND json_extract(body, '$.blob') IN (SELECT value FROM json_each(?))`;

/**
 * Looks through all the talks for these files. Only the daemon can read its own database, which it holds alone, so this
 * works in small steps, and `pause` lets it answer between two of them.
 */
export async function shownIn(
  store: Pick<Store, 'readTx'>,
  files: readonly string[],
  pause: () => Promise<unknown>,
): Promise<Shown[]> {
  if (files.length === 0) return [];
  const all = async (table: 'messages' | 'cards', sql: string): Promise<Row[]> => {
    const found: Row[] = [];
    for (let from = 0, last = 1; from < last; from += SLICE) {
      last = store.readTx((r) => {
        found.push(...r.prepare(sql).all([from, from + SLICE, JSON.stringify(files)]));
        return Number(r.prepare(`SELECT max(rowid) AS n FROM ${table}`).get()?.['n'] ?? 0);
      });
      await pause();
    }
    return found;
  };
  const [messages, cards] = [await all('messages', IN_MESSAGES), await all('cards', ON_CARDS)];
  return files.map((sha256) => {
    const here = (rows: Row[]): Row[] => rows.filter((r) => r['blob'] === sha256);
    const [newest] = here([...messages, ...cards]).sort(
      (a, b) => Number(b['created_at']) - Number(a['created_at']),
    );
    const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
    return {
      ...{ sha256, name: text(newest?.['name']), thread: text(newest?.['thread_id']) },
      messages: [...new Set(here(messages).map((m) => String(m['id'])))],
      cards: here(cards).map((c) => String(c['id'])),
    };
  });
}

/** Every place that shows the file says that it was lost, or shows it as before. */
export function markLost(t: Tx, shown: Shown, isLost: boolean): void {
  const marked = <T extends { lost?: boolean }>(place: T): T => {
    const next = { ...place, lost: true };
    if (!isLost) delete (next as T).lost;
    return next;
  };
  const jsonOf = <T>(sql: string, id: string): T | null => {
    const row = t.prepare(sql).get([id]);
    return row === undefined ? null : (JSON.parse(String(row['json'])) as T);
  };
  for (const id of shown.messages) {
    const blocks = jsonOf<MessageBlock[]>('SELECT blocks AS json FROM messages WHERE id = ?', id);
    const next = blocks?.map((b) => (b.type === 'attachment' && b.blob === shown.sha256 ? marked(b) : b));
    if (next !== undefined) orAsItIs(() => t.savepoint(() => t.rewriteMessage(id, next)));
  }
  for (const id of shown.cards) {
    const body = jsonOf<FileCard>('SELECT body AS json FROM cards WHERE id = ?', id);
    if (body !== null) orAsItIs(() => t.savepoint(() => t.updateCard(id, { body: marked(body) })));
  }
}

/** A message whose other words could not be stored today keeps its form, and the owner's word on the file stands. */
function orAsItIs(change: () => void): void {
  try {
    change();
  } catch (e) {
    if (!(e instanceof XinuError)) throw e;
  }
}
