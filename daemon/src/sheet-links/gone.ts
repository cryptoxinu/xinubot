import { plain } from '../connections/identity.ts';
import { type Reader, meta } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { findCollection, findRow, titleOf } from '../trackers/rows.ts';
import type { SheetWriter } from '../trackers/sheet.ts';
import type { Collection } from '../trackers/types.ts';
import { type Link, fileOf, nameOf } from './link.ts';
import { openOf, resolve, tell } from './notices.ts';
import type { GoneRow } from './step.ts';

/** The card of rows whose line is gone from the sheet, and that only the owner takes away. */
export const GONE = 'sheet_gone';
const [MOST_NAMED, MOST_LETTERS] = [12, 80];

type At = Pick<Link, 'space' | 'collection'>;
/** Which rows the open card is about, by their ids alone. */
const keyOf = ({ space, collection }: At): string => `sheet_gone:${space}/${collection}`;
const waiting = (r: Reader, at: At): GoneRow[] => JSON.parse(meta(r, keyOf(at)) ?? '[]') as GoneRow[];
function put(t: Tx, at: At, rows: readonly GoneRow[], now = 0): void {
  if (rows.length === 0) t.prepare('DELETE FROM meta WHERE key = ?').run([keyOf(at)]);
  else
    t.prepare(
      `INSERT INTO meta (key, value, created_at) VALUES (?1, ?2, ?3)
       ON CONFLICT (key) DO UPDATE SET value = ?2`,
    ).run([keyOf(at), JSON.stringify(rows), now]);
}
const isThere = (r: Reader, { id }: GoneRow): boolean => findRow(r, id)?.deletedAt === null;

interface Ask {
  rows: readonly GoneRow[];
  now: number;
  first?: string;
  /** The card whose button was pressed. Whoever answers it settles it. */
  but?: string;
}
function ask(t: Tx, c: Collection, link: Link, { rows, now, first = '', but }: Ask): void {
  for (const id of openOf(t, link, GONE)) if (id !== but) resolve(t, id);
  put(t, link, rows, now);
  if (rows.length === 0) return;
  const names = rows.map(({ id }) => `“${plain(titleOf(c, findRow(t, id)?.data ?? {}), MOST_LETTERS)}”`);
  const more = names.length - MOST_NAMED;
  const [is, them, rest] =
    rows.length === 1 ? ['1 row', 'It stays', 'it'] : [`${rows.length} rows`, 'They stay', 'them'];
  tell(t, link, {
    ...{ code: GONE, isFromOutside: true, actions: ['other', 'keep'] },
    text: `${first}${is} of ${nameOf(link.collection)} ${rows.length === 1 ? 'is' : 'are'} not in ${fileOf(link)} any more: ${names.slice(0, MOST_NAMED).join(', ')}${more > 0 ? `, and ${more} more` : ''}. ${them} here, as only you take ${rest} away.`,
    other: { label: 'Remove here too' },
  });
}
/** After a step: rows that it had to leave there, beside those that the open card names and the sheet still has not. */
export function tellGone(
  t: Tx,
  c: Collection,
  link: Link,
  step: { refused: readonly GoneRow[]; rows: ReadonlySet<string>; now: number },
): void {
  // Once the owner has settled the card, nothing of it is asked again.
  const old = openOf(t, link, GONE).length === 0 ? [] : waiting(t, link);
  const still = old.filter((x) => !step.rows.has(x.id) && isThere(t, x));
  if (step.refused.length === 0 && still.length === old.length) return;
  const by = new Map([...still, ...step.refused].map((x) => [x.id, x]));
  ask(t, c, link, { rows: [...by.values()], now: step.now });
}
/** The link is over, and with it what was asked of it. */
export function dropGone(t: Tx, link: Link): void {
  for (const id of openOf(t, link, GONE)) resolve(t, id);
  put(t, link, []);
}

/**
 * The tap of the owner takes the rows away. One that was changed since they were asked is another one, and they are asked
 * once more. `changeId`: by it all of them come back. How many went.
 */
export function removeGone(
  t: Tx,
  writer: Pick<SheetWriter, 'removeFor'>,
  link: Link,
  { cardId, now, ...w }: { changeId: string; deviceId: string; cardId: string; now: number },
): number {
  const c = findCollection(t, link.space, link.collection);
  if (c === null) throw new XinuError('conflict', 'this tracker is gone', { reason: 'changed_since' });
  const rows = waiting(t, link).filter((x) => isThere(t, x));
  const isSame = ({ id, rev }: GoneRow): boolean => findRow(t, id)?.rev === rev;
  const same = rows.filter(isSame);
  // Both are known before the first one goes, as each that goes has another revision by that.
  const others = rows.filter((x) => !isSame(x)).map(({ id }) => ({ id, rev: findRow(t, id)?.rev ?? 0 }));
  for (const { id } of same) writer.removeFor(t, c, { recordId: id, ...w });
  put(t, link, []);
  if (others.length > 0)
    ask(t, c, link, {
      rows: others,
      now,
      but: cardId,
      first: 'Something here was changed since you were asked. ',
    });
  return same.length;
}
