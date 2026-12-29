import type { Json } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import type { Row, Tx } from '../store/index.ts';
import type {
  Candidate,
  Fields,
  Find,
  NoticedKind,
  NoticedSource,
  NoticedState,
  Prepared,
  Stage,
} from './types.ts';

/** Not over: it can still be told, answered and closed. */
export const OPEN: readonly NoticedState[] = ['found', 'told', 'yes'];
export const IS_OPEN = "state IN ('found', 'told', 'yes')";

export const isReady = ({ kind, fields }: Pick<Find, 'kind' | 'fields'>): boolean =>
  fields.needsSince !== true &&
  !fields.failedAt &&
  (!['promise', 'waits_for_you', 'no_answer'].includes(kind) || fields.checkedAt !== undefined);

/** Neither says what it is of. The class is as long as that of a piece of work, so "less" finds both by it. */
export const subjectOf = (c: Pick<Candidate, 'kind' | 'key'>): string =>
  sha256Hex(`find:${c.kind}:${c.key}`).slice(0, 32);
export const classIdOf = (c: Pick<Candidate, 'kind' | 'alike'>): string =>
  sha256Hex(`alike:${c.kind}:${c.alike}`).slice(0, 32);

const text = (r: Row, name: string): string | null => (typeof r[name] === 'string' ? r[name] : null);
const num = (r: Row, name: string): number | null => (r[name] === null ? null : Number(r[name]));
const of = <T>(r: Row, name: string): T => JSON.parse(String(r[name])) as T;

export const findOf = (r: Row): Find => ({
  ...{ id: String(r['id']), space: String(r['space']), kind: r['kind'] as NoticedKind },
  ...{ class: String(r['class']), state: r['state'] as NoticedState, stage: r['stage'] as Stage },
  ...{ worth: Number(r['worth']), title: String(r['title']), why: String(r['why']), quote: text(r, 'quote') },
  ...{ fields: of<Fields>(r, 'fields'), from: of<NoticedSource[]>(r, 'evidence') },
  ...{ labels: of<Find['labels']>(r, 'labels'), prepared: of<Prepared[]>(r, 'prepared') },
  ...{ accountId: text(r, 'account_id'), clock: num(r, 'clock'), showsAt: Number(r['shows_at']) },
  ...{ endsAt: Number(r['ends_at']), cardId: text(r, 'card_id'), toldAt: num(r, 'told_at') },
  ...{ overAt: num(r, 'over_at'), createdAt: Number(r['created_at']) },
});

export const findsWhere = (r: Reader, where: string, params: (string | number | null)[]): Find[] =>
  r.prepare(`SELECT * FROM finds WHERE ${where}`).all(params).map(findOf);
export const readFind = (r: Reader, id: string): Find | null => findsWhere(r, 'id = ?', [id])[0] ?? null;
export const findOfCard = (r: Reader, cardId: string): Find | null =>
  findsWhere(r, 'card_id = ?', [cardId])[0] ?? null;
/** Those of one kind in a space that are not over. */
export const openOf = (r: Reader, space: string, kind: NoticedKind): Find[] =>
  findsWhere(r, `space = ? AND kind = ? AND ${IS_OPEN} ORDER BY created_at, id`, [space, kind]);

/** Every text that comes from outside goes through the redactor, as whatever else is stored. */
const cleaned = <T>(t: Tx, value: T): T => t.cleanJson(value as unknown as Json, null) as unknown as T;

export function insertFind(t: Tx, c: Candidate, o: { id: string; now: number }): Find {
  const said = cleaned(t, {
    title: c.title,
    why: c.why,
    quote: c.quote ?? null,
    fields: c.fields,
    from: c.from,
  });
  t.prepare(
    `INSERT INTO finds (id, space, kind, subject, class, state, stage, worth, title, why, quote, fields,
       evidence, labels, prepared, account_id, clock, shows_at, ends_at, created_at)
     VALUES (?, ?, ?, ?, ?, 'found', 'found', 0, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?)`,
  ).run([
    ...[o.id, c.space, c.kind, subjectOf(c), classIdOf(c), said.title, said.why, said.quote],
    ...[JSON.stringify(said.fields), JSON.stringify(said.from)],
    ...[JSON.stringify(c.labels), c.accountId ?? null, c.clock ?? null, c.showsAt, c.endsAt, o.now],
  ]);
  return readFind(t, o.id) as Find;
}

export type Change = Partial<
  Pick<
    Find,
    | 'labels'
    | 'from'
    | 'stage'
    | 'worth'
    | 'title'
    | 'why'
    | 'fields'
    | 'prepared'
    | 'clock'
    | 'showsAt'
    | 'endsAt'
  > &
    Pick<Find, 'cardId' | 'toldAt' | 'overAt' | 'state'>
>;
const COLUMN: Readonly<Record<keyof Change, string>> = {
  ...{
    labels: 'labels',
    from: 'evidence',
    stage: 'stage',
    worth: 'worth',
    title: 'title',
    why: 'why',
    fields: 'fields',
    prepared: 'prepared',
  },
  ...{ clock: 'clock', showsAt: 'shows_at', endsAt: 'ends_at', cardId: 'card_id', toldAt: 'told_at' },
  ...{ overAt: 'over_at', state: 'state' },
};
export function changeFind(t: Tx, id: string, change: Change): void {
  const names = Object.keys(change) as (keyof Change)[];
  if (names.length === 0) return;
  const values = names.map((n) => {
    const v = change[n];
    if (n === 'labels') return JSON.stringify(v);
    if (n === 'fields' || n === 'prepared' || n === 'from') return JSON.stringify(cleaned(t, v));
    return (n === 'title' || n === 'why' ? cleaned(t, v) : (v ?? null)) as string | number | null;
  });
  t.prepare(`UPDATE finds SET ${names.map((n) => `${COLUMN[n]} = ?`).join(', ')} WHERE id = ?`).run([
    ...values,
    id,
  ]);
}

export interface By {
  who: 'code' | 'owner' | 'bot';
  deviceId?: string;
}
export function note(t: Tx, f: Find, state: NoticedState, by: By, now: number): void {
  t.prepare(
    'INSERT INTO find_history (find_id, state, before, by, device_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run([f.id, state, f.state, by.who, by.deviceId ?? null, now]);
}
/** What it was before the last thing that happened to it. */
export function lastOf(
  r: Reader,
  id: string,
): { before: NoticedState; state: NoticedState; by: string; at: number } | null {
  const row = r.prepare('SELECT * FROM find_history WHERE find_id = ? ORDER BY n DESC LIMIT 1').get([id]);
  if (row === undefined) return null;
  const { before, state, by } = row;
  return {
    ...{ before: before as NoticedState, state: state as NoticedState },
    ...{ by: String(by), at: Number(row['created_at']) },
  };
}
