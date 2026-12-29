import type { Json, Labels, Origin } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Row, Tx } from '../store/index.ts';
import { fromNotes } from './people-before.ts';
import { entriesIn, textOfEntries } from './people-handles.ts';
import {
  type Group,
  type JoinState,
  type Original,
  type OwnRecord,
  alone,
  entriesFrom,
  headOf,
  lessOf,
  wholeOf,
} from './people-parts.ts';

/** The records of people in their table: of whom each consists, and what stands there after a change. */

export const SELECT = "SELECT * FROM entities WHERE kind = 'person'";

export const labelsIn = (row: Row): Labels => {
  const l = JSON.parse(String(row['labels'])) as Partial<Labels>;
  return {
    ...{ spaces: l.spaces ?? [], private: l.private ?? true, untrusted: l.untrusted ?? false },
    privateSources: l.privateSources ?? [],
  };
};
const textIn = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** What a row says, of whomever it stands for. */
export const recordIn = (row: Row): Original => ({
  ...{ id: String(row['id']), name: String(row['name']), origin: row['origin'] as Origin },
  beforeCard: textIn(row['origin_before_card']) as Origin | null,
  ...{ audience: textIn(row['audience']), audienceConfirmed: row['audience_confirmed'] === 1 },
  voicePin: textIn(row['voice_pin']),
  entries: entriesIn(row['handles']),
  cardNames: JSON.parse(String(row['card_names'])) as Original['cardNames'],
  labels: labelsIn(row),
});
/** A removal has emptied it. Its id leads to those who are left. */
const isEmpty = (x: Pick<Original, 'name' | 'entries'>): boolean => x.name === '' && x.entries.length === 0;

/** Those who are one person each, by the rows that are at hand. */
export function groupsOf(r: Reader, heads: readonly Row[]): Group[] {
  const ids = heads.map((row) => String(row['id']));
  const joined = Map.groupBy(
    r
      .prepare(`${SELECT} AND merged_into IN (SELECT value FROM json_each(?)) ORDER BY created_at, id`)
      .all([JSON.stringify(ids)]),
    (row) => String(row['merged_into']),
  );
  return heads.map((row, i) => {
    const head = recordIn(row);
    const others = (joined.get(ids[i] ?? '') ?? []).map(recordIn).filter((x) => !isEmpty(x));
    if (others.length === 0 || isEmpty(head)) return alone(head);
    return keptIn(row, head, others) ?? fromNotes(r, head, others);
  });
}
/** Null: they were joined before anybody kept what the one at hand was by itself. */
function keptIn(row: Row, head: Original, others: readonly Original[]): Group | null {
  const [own, state] = [textIn(row['own_record']), textIn(row['join_state'])];
  if (own === null || state === null) return null;
  const { name, handles, cardNames } = JSON.parse(own) as OwnRecord;
  const { of, words, unsure, bonds = [], ...said } = JSON.parse(state) as JoinState;
  const placeOf = (x: Original): number => (of.includes(x.id) ? of.indexOf(x.id) : of.length);
  return {
    all: [
      { ...{ id: head.id, name, cardNames }, entries: entriesFrom(handles), ...said },
      ...others.toSorted((a, b) => placeOf(a) - placeOf(b)),
    ],
    ...{ words, unsure, bonds },
  };
}
export function groupOf(r: Reader, head: Row): Group {
  const [g] = groupsOf(r, [head]);
  return g ?? alone(recordIn(head));
}

/** Writes them down. The one at hand shows what holds of all, and each keeps its own. */
export function keep(t: Tx, g: Group): void {
  const [head, ...others] = [headOf(g), ...g.all.slice(1)];
  const { name, entries, cardNames, id, ...said } = head;
  const own: OwnRecord = { name, handles: JSON.parse(textOfEntries(entries)) as Json[], cardNames };
  const { words, unsure, bonds } = g;
  const state: JoinState = { ...said, of: others.map((x) => x.id), words, unsure, bonds };
  const isMany = others.length > 0;
  write(t, wholeOf(g), {
    into: null,
    ...{ own: isMany ? JSON.stringify(own) : null, state: isMany ? JSON.stringify(state) : null },
  });
  for (const x of others) write(t, x, { into: id, own: null, state: null });
}
function write(
  t: Tx,
  x: Original,
  o: { into: string | null; own: string | null; state: string | null },
): void {
  t.prepare(
    `UPDATE entities SET name = ?, handles = ?, card_names = ?, audience = ?, audience_confirmed = ?, voice_pin = ?,
       origin = ?, origin_before_card = ?, labels = ?, merged_into = ?, own_record = ?, join_state = ? WHERE id = ?`,
  ).run([
    ...[x.name, textOfEntries(x.entries), JSON.stringify(x.cardNames)],
    ...[x.audience, x.audienceConfirmed ? 1 : 0, x.voicePin],
    ...[x.origin, x.beforeCard, JSON.stringify(x.labels), o.into, o.own, o.state, x.id],
  ]);
}

/** Nothing is left of what this record said. Whoever asks for its id finds `into`. */
export function empty(t: Tx, id: string, into: string | null): void {
  t.prepare(
    `UPDATE entities SET name = '', handles = '[]', card_names = '{}', own_record = NULL, join_state = NULL,
       merged_into = ? WHERE id = ?`,
  ).run([into, id]);
}
/** All who were joined to `from`, those of whom nothing is left too, are led to `to` from now on. */
export function lead(t: Tx, from: string, to: string): void {
  t.prepare('UPDATE entities SET merged_into = ?1 WHERE (id = ?2 OR merged_into = ?2) AND id <> ?1').run([
    ...[to, from],
  ]);
}

/** Those of a group who are left, under the id of the first of them. Who they are, and that they are one, stays. */
export function keepLeft(t: Tx, g: Group, gone: readonly string[]): void {
  const { id } = headOf(g);
  const left = lessOf(g, gone);
  const now = left === null ? id : headOf(left).id;
  for (const one of gone) empty(t, one, one === now ? null : now);
  if (left === null) return;
  keep(t, left);
  if (now !== id) lead(t, id, now);
}

/**
 * Once at each start, before anything is removed: whoever was joined before CHANGES 1370 gets a record of what each of them
 * was. After it the notes of those joins are not read again, and a removal can take them.
 */
export function keepOlderJoins(t: Tx): number {
  const heads = t
    .prepare(
      `${SELECT} AND merged_into IS NULL AND own_record IS NULL AND id IN (
         SELECT merged_into FROM entities WHERE merged_into IS NOT NULL AND (name <> '' OR handles <> '[]'))`,
    )
    .all();
  const many = groupsOf(t, heads).filter((g) => g.all.length > 1);
  for (const g of many) keep(t, g);
  return many.length;
}
