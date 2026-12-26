import type { Reader } from '../engine/rows.ts';
import type { AttentionItem, Lowers } from '../gateway/push/types.ts';
import type { Tx } from '../store/index.ts';
import { asksOfEnd } from '../trackers/at-rest.ts';
import { type ItemClass, classOf } from './classes.ts';
import type { Decisions } from './log.ts';

export type Word = 'less' | 'never' | 'more';

export function wordOf(
  r: Reader,
  c: Pick<ItemClass, 'space' | 'kind' | 'class'>,
): Exclude<Word, 'more'> | null {
  const row = r
    .prepare('SELECT word FROM attention_rates WHERE space = ? AND kind = ? AND class = ?')
    .get([c.space, c.kind, c.class]);
  return row === undefined ? null : row['word'] === 'never' ? 'never' : 'less';
}
/** From now on. "More" puts it back to what it was at the start. */
export function setWord(t: Tx, c: ItemClass, word: Word, now: number): void {
  const key = [c.space, c.kind, c.class];
  if (word === 'more')
    t.prepare('DELETE FROM attention_rates WHERE space = ? AND kind = ? AND class = ?').run(key);
  else
    t.prepare(
      `INSERT INTO attention_rates (space, kind, class, word, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (space, kind, class) DO UPDATE SET word = excluded.word, created_at = excluded.created_at`,
    ).run([...key, word, now]);
}

/** What the owner wants less of makes no sound, before anything else is asked. It can only lower (R-437). */
export function ownersWord(o: { read: <T>(fn: (r: Reader) => T) => T; decisions: Decisions }): Lowers {
  return (item: AttentionItem, asked, now) =>
    o.read((r) => {
      // Whether a tracker is still kept is asked on one row, and is no reason to speak.
      if (item.kind === 'question') return asksOfEnd(r, item.id);
      if (item.asked || item.kind !== 'result') return false;
      const before = o.decisions.last(r, item.id);
      // Asked again after a start or by another device, it is what it was.
      if (before !== null) return before.reason === 'less';
      const c = classOf(r, item.id);
      if (c === null || wordOf(r, c) === null) return false;
      o.decisions.add({ item, asked, channel: 'row', at: now, reason: 'less', until: null });
      return true;
    });
}
