import type { Json, MessageBlock } from '@xinu/proto';
import { editsBetween, moveOffset } from '../redact/edits.ts';
import type { SqlDriver } from './driver.ts';

const wordsOf = (blocks: readonly MessageBlock[]): string =>
  blocks.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');

/**
 * What a message has taught is known by its place in the words (L89a). When a value of them goes into the vault later, or
 * comes back out of it, the words behind it move, and these places with them. Else a task would learn half a sentence.
 */
export function moveTaught(
  db: Pick<SqlDriver, 'prepare'>,
  id: string,
  before: readonly MessageBlock[],
  after: readonly MessageBlock[],
): void {
  const rows = db
    .prepare(
      'SELECT rowid AS n, message_id, from_at, to_at, wish FROM taught WHERE message_id = ?1 OR instr(wish, ?1) > 0',
    )
    .all([id]);
  const [old, now] = [wordsOf(before), wordsOf(after)];
  if (rows.length === 0 || old === now) return;
  const edits = editsBetween(old, now);
  const placed = (start: number, end: number): { start: number; end: number } => {
    const from = moveOffset(start, edits, 'start');
    return { start: from, end: Math.max(from + 1, moveOffset(end, edits, 'end')) };
  };
  const moved = (v: Json): Json => {
    if (Array.isArray(v)) return v.map(moved);
    if (typeof v !== 'object' || v === null) return v;
    if (v['messageId'] === id && typeof v['start'] === 'number' && typeof v['end'] === 'number')
      return { ...v, ...placed(v['start'], v['end']) };
    return Object.fromEntries(Object.entries(v).map(([name, x]) => [name, moved(x)]));
  };
  // From the last one on when the words grow, and from the first one on when they shrink: no two have one place.
  const isLonger = now.length > old.length;
  rows.sort((a, b) => (Number(a['from_at']) - Number(b['from_at'])) * (isLonger ? -1 : 1));
  for (const x of rows) {
    const [from, to] = [Number(x['from_at']), Number(x['to_at'])];
    const { start, end } = x['message_id'] === id ? placed(from, to) : { start: from, end: to };
    const wish = typeof x['wish'] === 'string' ? JSON.stringify(moved(JSON.parse(x['wish']) as Json)) : null;
    db.prepare('UPDATE OR REPLACE taught SET from_at = ?, to_at = ?, wish = ? WHERE rowid = ?').run([
      ...[start, end, wish, Number(x['n'])],
    ]);
  }
}
