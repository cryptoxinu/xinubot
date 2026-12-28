import type { HeldBackRow } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Visibility } from '../gateway/private.ts';
import { Registry } from '../registry.ts';

export const HELD_DAYS = 7;
const DAY_MS = 24 * 60 * 60_000;
const MOST = 200;

/** The reasons of R-441, by those of the log. What the owner has set for one piece of work holds nothing back. */
const REASONS = {
  ...{ quiet: 'quiet_hours', cap: 'budget', brief: 'bundled', less: 'you_said_less' },
  ...{ learned: 'learned_less', first: 'first_days' },
} as const satisfies Record<string, HeldBackRow['reason']>;
type Kept = keyof typeof REASONS;

/** What did not get the channel that it asked for, the newest first: ids and codes, and no word of what it is about. */
export function heldBack(
  r: Reader,
  o: { now: number; days?: number; space?: string; seen: Visibility },
): HeldBackRow[] {
  const from = o.now - (o.days ?? HELD_DAYS) * DAY_MS;
  return r
    .prepare(
      `SELECT l.item_id, l.kind, l.reason, l.created_at, h.id AS thread_id, h.bot, h.space
       FROM attention_log l LEFT JOIN cards c ON c.id = l.item_id LEFT JOIN runs r ON r.id = l.item_id
         JOIN threads h ON h.id = ifnull(c.thread_id, r.thread_id)
       WHERE l.id IN (SELECT max(id) FROM attention_log GROUP BY item_id) AND l.created_at >= ?1
         AND l.reason IN (SELECT value FROM json_each(?2)) AND (?3 IS NULL OR h.space = ?3)
       ORDER BY l.id DESC LIMIT ?4`,
    )
    .all([from, JSON.stringify(Object.keys(REASONS)), o.space ?? null, MOST])
    .filter((x) => o.seen.thread(String(x['thread_id'])))
    .map((x) => ({
      ...{ itemId: String(x['item_id']), kind: String(x['kind']), at: Number(x['created_at']) },
      ...{ threadId: String(x['thread_id']), bot: String(x['bot']), space: String(x['space']) },
      reason: REASONS[x['reason'] as Kept],
    }));
}

/** What another part of the daemon did not even look at, in one sentence of its own. */
export type HeldNote = (r: Reader, now: number) => string | null;
const notes = new Registry<string, HeldNote>('note on what was held back');
/** In `wire`. */
export const registerHeldNote = (name: string, note: HeldNote): void => notes.add(name, note);
export const heldNotes = (r: Reader, now: number): string[] =>
  notes
    .keys()
    .toSorted()
    .flatMap((name) => notes.get(name)?.(r, now) ?? []);

const WORDS: Readonly<Record<HeldBackRow['reason'], string>> = {
  quiet_hours: 'came while it was quiet',
  budget: 'came after the last notification of a day',
  bundled: 'went into the morning card',
  you_said_less: 'came from work you want to hear less of',
  learned_less: 'was of a kind you hardly ever use',
  first_days: 'came in the first days, when I tell you little',
};
/** The answer to "What did you hold back?", in one line of ours. */
export function heldWords(rows: readonly HeldBackRow[], more: readonly string[] = []): string {
  if (rows.length === 0) return [`I held nothing back in the last ${HELD_DAYS} days.`, ...more].join(' ');
  const counts = (Object.keys(WORDS) as HeldBackRow['reason'][]).flatMap((reason) => {
    const n = rows.filter((x) => x.reason === reason).length;
    return n === 0 ? [] : [`${n} ${WORDS[reason]}`];
  });
  const what = rows.length === 1 ? 'one thing' : `${rows.length} things`;
  const all = counts.length < 2 ? counts.join('') : `${counts.slice(0, -1).join(', ')} and ${counts.at(-1)}`;
  return [
    `I held back ${what} in the last ${HELD_DAYS} days: ${all}. Everything is in the inbox and in its talk.`,
    ...more,
  ].join(' ');
}
