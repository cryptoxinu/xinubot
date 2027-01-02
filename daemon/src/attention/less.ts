import type { Reader } from '../engine/rows.ts';
import { findOfCard } from '../finders/rows.ts';
import { whyQuiet } from '../finders/worth.ts';
import type { AttentionItem, Lowers } from '../gateway/push/types.ts';
import type { Tx } from '../store/index.ts';
import { asksOfEnd } from '../trackers/at-rest.ts';
import { type ItemClass, classOf } from './classes.ts';
import type { Decisions } from './log.ts';
import { wordOf } from './said.ts';

export { wordOf } from './said.ts';

export type Word = 'less' | 'never' | 'more';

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

/** Why nothing else is asked any more: said by the owner, or learned from them. */
const HELD: ReadonlySet<string | null> = new Set(['less', 'learned', 'first']);

/** What the owner wants less of makes no sound, before anything else is asked. It can only lower (R-437). */
export function ownersWord(o: { read: <T>(fn: (r: Reader) => T) => T; decisions: Decisions }): Lowers {
  return (item: AttentionItem, asked, now) =>
    o.read((r) => {
      // Whether a tracker is still kept is asked on one row, and is no reason to speak.
      if (item.kind === 'question') return asksOfEnd(r, item.id);
      if (item.asked || (item.kind !== 'result' && item.kind !== 'find')) return false;
      const before = o.decisions.last(r, item.id);
      // Asked again after a start or by another device, it is what it was.
      if (before !== null) return HELD.has(before.reason);
      const c = classOf(r, item.id);
      if (c !== null && wordOf(r, c) !== null) {
        o.decisions.add({ item, asked, channel: 'row', at: now, reason: 'less', until: null });
        return true;
      }
      // What the bot noticed by itself is held to what was of use before, and to little in the first days.
      const find = item.kind === 'find' ? findOfCard(r, item.id) : null;
      const reason = find === null ? null : whyQuiet(r, find, now);
      if (reason === null) return false;
      o.decisions.add({ item, asked, channel: 'card', at: now, reason, until: null });
      return true;
    });
}
