import { finderOf } from '../memory/purge/texts.ts';
import { UNSPACED } from '../memory/tombstones.ts';
import type { PlaceItem, PurgePlace } from '../ports.ts';
import type { Row, Store } from '../store/index.ts';
import type { StoredDrafts } from './drafts.ts';
import { wordsOf } from './normalise.ts';
import { sentencesOf } from './sentences.ts';
import type { DraftContext } from './types.ts';

const SHOWN = 120;
/** From here on a text is nobody else's. Below that, "Two keys" and "See you on Monday" stand in many notes. */
const OWN_TEXT = { words: 5, letters: 24, unspaced: 10 };
const OWN_SENTENCE = { words: 8, letters: 40, unspaced: 16 };
/** Shorter ones would only name half of the notes to the owner. */
const LEAST_WORDS = 3;
/** Words of ours beside those that somebody wrote: "customer", "confirmed". */
const OURS: ReadonlySet<string> = new Set([
  'audience',
  'knownBy',
  'kind',
  'entity',
  'pin',
  'flag',
  'flags',
  'step',
]);

interface Read {
  item: PlaceItem;
  text: string;
  isShort: boolean;
}

/** What a draft keeps beside its text: its people, what was asked for and what the model wrote. It goes with the draft. */
export function contextPlace(o: { store: () => Store; drafts: StoredDrafts }): PurgePlace {
  const rows = (refs: readonly string[] | null): Row[] =>
    o.store().readTx((r) =>
      r
        .prepare(
          `SELECT d.id, d.created_at, d.context, c.body ->> 'text' AS text,
             (SELECT json_group_array(e.diff ->> 'said') FROM style_events e
               WHERE e.draft_id = d.id AND e.diff ->> 'said' IS NOT NULL) AS remarks
           FROM drafts d LEFT JOIN cards c ON c.id = d.card_id
           WHERE d.context <> '{}' AND (?1 IS NULL OR d.id IN (SELECT value FROM json_each(?1))) ORDER BY d.id`,
        )
        .all([refs === null ? null : JSON.stringify(refs)]),
    );
  const itemOf = (row: Row, preview: string): PlaceItem => ({
    ...{ ref: String(row['id']), kind: 'draft', at: Number(row['created_at']) },
    preview: preview.replace(/\s+/g, ' ').trim().slice(0, SHOWN),
  });
  return {
    name: 'drafts.context',
    find: (text) =>
      Promise.try(() => {
        const find = finderOf([text]);
        return rows(null).flatMap((row) => {
          const hit = textsOf(JSON.parse(String(row['context']))).find((x) => find(x) !== null);
          return hit === undefined ? [] : [itemOf(row, hit)];
        });
      }),
    read: (refs) => Promise.try(() => rows(refs).flatMap((row) => read(row, itemOf))),
    remove: (refs, tombstoneId) =>
      Promise.try(() =>
        o.store().tx((t) => {
          for (const ref of refs) if (ref.startsWith('drf_')) o.drafts.purge(t, ref, tombstoneId);
        }),
      ),
  };
}

/**
 * The texts by which the same is found elsewhere: whole ones, and sentences that are long enough to be of this draft. A
 * name, a subject or a point of two words is none, since a line of a note that has it says something else.
 */
function read(row: Row, itemOf: (row: Row, preview: string) => PlaceItem): Read[] {
  const c = JSON.parse(String(row['context'])) as DraftContext;
  const now = typeof row['text'] === 'string' ? row['text'] : c.modelText;
  const remarks = JSON.parse(String(row['remarks'])) as string[];
  const { brief, points, verbatim, subject } = c.ask;
  const item = itemOf(row, now);
  const found = new Map<string, boolean>();
  const add = (text: string, least: typeof OWN_TEXT): void => {
    // On one line: a purge looks for each line of what it is given, and one of them can be "Thanks".
    const flat = text.replace(/\s+/g, ' ').trim();
    if (isAtLeast(flat, least)) found.set(flat, false);
    else if (wordsOf(flat).length >= LEAST_WORDS && !found.has(flat)) found.set(flat, true);
  };
  for (const text of [now, c.modelText, ...(c.wroteBefore ?? []), ...remarks, ...verbatim]) {
    add(text, OWN_TEXT);
    for (const s of sentencesOf(text)) add(s.text, OWN_SENTENCE);
  }
  // What was asked for is in the words of a bot, or in those of the owner's message.
  for (const text of [brief, ...points]) for (const s of sentencesOf(text)) add(s.text, OWN_SENTENCE);
  for (const text of [c.subject, subject]) if (text !== undefined) add(text, OWN_SENTENCE);
  return found.size === 0
    ? [{ item, text: '', isShort: true }]
    : [...found].map(([text, isShort]) => ({ item, text, isShort }));
}
const isAtLeast = (text: string, least: typeof OWN_TEXT): boolean =>
  UNSPACED.test(text)
    ? text.length >= least.unspaced
    : text.length >= least.letters && wordsOf(text).length >= least.words;

const textsOf = (v: unknown): string[] =>
  typeof v === 'string'
    ? [v]
    : typeof v === 'object' && v !== null
      ? Object.entries(v).flatMap(([key, x]) => (OURS.has(key) ? [] : textsOf(x)))
      : [];
