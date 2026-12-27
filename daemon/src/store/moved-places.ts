import type { MessageBlock } from '@xinu/proto';
import { editsBetween, moveOffset } from '../redact/edits.ts';
import type { SqlDriver } from './driver.ts';

/** The texts of a message as places count in them. */
export const wordsOf = (blocks: readonly MessageBlock[]): string =>
  blocks.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');

export interface Span {
  start: number;
  end: number;
}
/**
 * Where a place of the old words stands in the new ones. When a value goes into the vault later, or comes back out of it,
 * the words behind it move. Null: nothing has changed.
 */
export function placer(old: string, now: string): ((p: Span) => Span) | null {
  if (old === now) return null;
  const edits = editsBetween(old, now);
  return ({ start, end }) => {
    const from = moveOffset(start, edits, 'start');
    return { start: from, end: Math.max(from + 1, moveOffset(end, edits, 'end')) };
  };
}

interface Interview {
  wish: (Span & { id: string }) | null;
  said: Record<string, Span & { id: string }>;
  values: Record<string, string>;
  open: string[];
  /** Its bot is made, and the wish is all that it holds. */
  over?: true;
}
/**
 * The same for the interview on a new bot (L27b), which knows what the owner said by its place in a message or in the
 * answer on a card. What does not stand there any more as it was said is open again, and what a model made of it goes.
 */
export function moveInterviews(db: Pick<SqlDriver, 'prepare'>, id: string, old: string, now: string): void {
  const placed = placer(old, now);
  if (placed === null) return;
  const rows = db
    .prepare("SELECT key, value FROM meta WHERE key GLOB 'bot_interview:*' AND instr(value, ?) > 0")
    .all([id]);
  const write = db.prepare('UPDATE meta SET value = ? WHERE key = ?');
  for (const { key, value } of rows) {
    const i = JSON.parse(String(value)) as Interview;
    const wish = i.wish?.id === id ? { ...i.wish, ...placed(i.wish) } : i.wish;
    if (i.over === true) {
      write.run([JSON.stringify({ ...i, wish }), String(key)]);
      continue;
    }
    const [said, values, open] = [{ ...i.said }, { ...i.values }, new Set(i.open)];
    for (const [field, p] of Object.entries(i.said)) {
      if (p.id !== id) continue;
      const next = placed(p);
      if (now.slice(next.start, next.end) === old.slice(p.start, p.end)) {
        said[field] = { ...p, ...next };
        continue;
      }
      Reflect.deleteProperty(said, field);
      Reflect.deleteProperty(values, field);
      open.add(field);
    }
    write.run([JSON.stringify({ ...i, wish, said, values, open: [...open] }), String(key)]);
  }
}
