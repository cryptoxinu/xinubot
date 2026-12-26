import type { Json } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { findCollection, findRow } from '../trackers/rows.ts';
import type { Collection, FieldDef, Pattern, RowOf, Slot, Values } from '../trackers/types.ts';
import { sameKey } from '../trackers/values.ts';
import { isOfCode } from './entry.ts';
import { ENTRY } from './mark.ts';
import { type Reading, readBy } from './patterns.ts';

/** For so long "no, 6" is about the entry right above (rule 57). */
const JUST_MS = 10 * 60_000;

/** The entry that the newest line of a talk tells of, when nobody has spoken of anything else since. */
export interface Last {
  c: Collection;
  row: RowOf;
}
export function lastEntry(r: Reader, threadId: string, now: number): Last | null {
  const card = r
    .prepare(
      'SELECT id, kind, body, run_id, created_at FROM cards WHERE thread_id = ? ORDER BY rowid DESC LIMIT 1',
    )
    .get([threadId]);
  if (card?.['kind'] !== 'notice' || now - Number(card['created_at']) > JUST_MS) return null;
  if ((JSON.parse(String(card['body'])) as { code?: string }).code !== ENTRY) return null;
  // A card and a message share no number. What came after the words that the card answers came after the card.
  const spoken = r
    .prepare(
      `SELECT 1 AS n FROM messages WHERE thread_id = ?1 AND role = 'bot' AND run_id IS NOT ?2
         AND CASE WHEN ?2 IS NULL THEN created_at >= ?3
             ELSE n > ifnull((SELECT max(n) FROM messages WHERE run_id = ?2 AND role = 'owner'), 0) END LIMIT 1`,
    )
    .get([threadId, card['run_id'] ?? null, Number(card['created_at'])]);
  if (spoken !== undefined) return null;
  const made = r
    .prepare('SELECT record_id FROM record_history WHERE change_id = ? AND undone_by IS NULL')
    .all([String(card['id'])]);
  const row = made.length === 1 ? findRow(r, String(made[0]?.['record_id'])) : null;
  if (row === null || row.deletedAt !== null) return null;
  const c = findCollection(r, row.space, row.collection);
  return c === null ? null : { c, row };
}

const NO = 'no|nope|sorry|oops|actually|correction|rather|nein|nee|sorry nein|quatsch|falsch|wrong';
const IT =
  `make it|make that|i meant|i mean|meant|it was|that was|it should be|should be|change it to|change that to|it
  is|it's|ich meinte|meinte|es waren|es war|das waren|das war|mach daraus|sollte sein`.replace(/\s+/g, ' ');
const NOT = 'not|instead of|rather than|and not|nicht|statt|anstatt|und nicht';
const NEW = '{to}';
const OLD = '{from}';
/** "No, 6", "make it 6", "6, not 5", "not 5 but 6". Alone, "6" may be anything. */
const FORMS: readonly (readonly string[])[] = [
  [NO, NEW],
  [IT, NEW],
  [NO, IT, NEW],
  [NEW, NOT, OLD],
  [NO, NEW, NOT, OLD],
  [IT, NEW, NOT, OLD],
  [NO, IT, NEW, NOT, OLD],
  [NOT, OLD, 'but|sondern|rather', NEW],
  [NOT, OLD, NEW],
];
/** What a word or two can put right. A name can be anything, "no, thanks" as well. */
const SAYABLE: ReadonlySet<FieldDef['type']> = new Set(['number', 'money', 'date', 'select']);

/** The one field that a sentence puts right, with its new value. Null when it says none, or fits two of them. */
export function correction(words: string, { c, row }: Last, how: Reading): Values | null {
  const found = new Map<string, Json>();
  for (const f of c.schema.fields) {
    const now = row.data[f.name];
    if (!SAYABLE.has(f.type) || isOfCode(c.slug, f.name) || now === undefined || now === null) continue;
    for (const value of newOnes(words, f, now, { how, unit: unitOf(c, f.name, now) }))
      if (!sameKey(value, now)) found.set(JSON.stringify([f.name, value]), { [f.name]: value });
  }
  const [one, ...more] = found.values();
  return one === undefined || more.length > 0 ? null : (one as Values);
}

function unitOf(c: Collection, field: string, now: Json): string | undefined {
  const currency = (now as { currency?: Json } | null)?.currency;
  if (typeof currency === 'string') return currency;
  return (c.schema.capture ?? []).flatMap((p) => p.slots).find((s) => s.field === field)?.unit;
}

function newOnes(
  words: string,
  f: FieldDef,
  now: Json,
  { how, unit }: { how: Reading; unit: string | undefined },
): Json[] {
  const options = f.options === undefined ? {} : { options: f.options };
  const fields: FieldDef[] = ['to', 'from'].map((name) => ({ name, type: f.type, ...options }));
  // Without its unit a number is one in the unit that stands there.
  const units = unit === undefined ? [undefined] : [unit, undefined];
  const slot = (field: string, u: string | undefined): Slot => ({
    ...{ field, type: f.type },
    ...(u === undefined ? {} : { unit: u }),
  });
  const reading: Reading = {
    ...{ ...how, fields },
    before: () => (typeof now === 'number' ? [now] : []),
  };
  return FORMS.flatMap((form) =>
    units.flatMap((to) =>
      (form.includes(OLD) ? units : [undefined]).flatMap((from): Json[] => {
        const slots = [slot('to', to), ...(form.includes(OLD) ? [slot('from', from)] : [])];
        const pattern: Pattern = { words: [...form], slots };
        const read = readBy(pattern, words, reading);
        const value = read?.['to'];
        if (value === undefined || value === null) return [];
        return form.includes(OLD) && !sameSize(read?.['from'] ?? null, now) ? [] : [signed(value, now)];
      }),
    ),
  );
}
const minorOf = (v: Json): number | undefined => {
  const minor = (v as { minor?: Json } | null)?.minor;
  return typeof minor === 'number' ? minor : undefined;
};
/** What was paid stays paid. */
const signed = (value: Json, now: Json): Json => {
  const minor = minorOf(value);
  return minor === undefined || (minorOf(now) ?? 0) >= 0
    ? value
    : { ...(value as Values), minor: -Math.abs(minor) };
};
const sameSize = (said: Json, now: Json): boolean => sameKey(signed(said, now), now);
