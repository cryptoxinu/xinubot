import type { Reader } from '../../engine/rows.ts';
import type { Row, Tx } from '../../store/index.ts';
import type { Aim, Told } from './types.ts';

const aimOf = (x: Row): Aim => ({
  ...{ n: Number(x['n']), space: String(x['space']), collection: String(x['collection']) },
  what: JSON.parse(String(x['what'])) as Aim['what'],
  before: typeof x['before'] === 'string' ? (JSON.parse(x['before']) as Aim['before']) : null,
  ...{ period: String(x['period']), told: x['told'] === null ? null : (String(x['told']) as Told) },
  cardId: typeof x['card_id'] === 'string' ? x['card_id'] : null,
  ...{ said: String(x['said']), bot: String(x['bot']), createdAt: Number(x['created_at']) },
  droppedAt: typeof x['dropped_at'] === 'number' ? x['dropped_at'] : null,
});

/** The aims that hold, the oldest first. */
export const aimsIn = (r: Reader, at: { space?: string; collection?: string } = {}): Aim[] =>
  r
    .prepare(
      `SELECT * FROM aims WHERE dropped_at IS NULL AND (?1 IS NULL OR space = ?1)
         AND (?2 IS NULL OR collection = ?2) ORDER BY n`,
    )
    .all([at.space ?? null, at.collection ?? null])
    .map(aimOf);
export function findAim(r: Reader, n: number): Aim | null {
  const x = r.prepare('SELECT * FROM aims WHERE n = ?').get([n]);
  return x === undefined ? null : aimOf(x);
}
export function aimOfCard(r: Reader, cardId: string): Aim | null {
  const x = r.prepare('SELECT * FROM aims WHERE card_id = ?').get([cardId]);
  return x === undefined ? null : aimOf(x);
}

export function addAim(
  t: Tx,
  a: Pick<Aim, 'space' | 'collection' | 'what' | 'said' | 'bot' | 'createdAt'>,
): number {
  const row = t
    .prepare(
      `INSERT INTO aims (space, collection, what, period, said, bot, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING n`,
    )
    .get([a.space, a.collection, JSON.stringify(a.what), a.what.since, a.said, a.bot, a.createdAt]);
  return Number(row?.['n']);
}
/** A change begins a new course. Undo puts the earlier one back, including what was told of it. */
export const putWhat = (
  t: Tx,
  n: number,
  w: Pick<Aim, 'what' | 'before' | 'said' | 'period' | 'told'>,
): void =>
  void t
    .prepare('UPDATE aims SET what = ?, before = ?, said = ?, period = ?, told = ? WHERE n = ?')
    .run([
      ...[JSON.stringify(w.what), w.before === null ? null : JSON.stringify(w.before), w.said],
      ...[w.period, w.told, n],
    ]);
export const putCardOf = (t: Tx, n: number, cardId: string | null): void =>
  void t.prepare('UPDATE aims SET card_id = ? WHERE n = ?').run([cardId, n]);
export const putTold = (t: Tx, n: number, { period, told }: Pick<Aim, 'period' | 'told'>): void =>
  void t.prepare('UPDATE aims SET period = ?, told = ? WHERE n = ?').run([period, told, n]);
export const putDropped = (t: Tx, n: number, at: number | null): void =>
  void t.prepare('UPDATE aims SET dropped_at = ? WHERE n = ?').run([at, n]);

export const deleteAim = (t: Tx, n: number): void => void t.prepare('DELETE FROM aims WHERE n = ?').run([n]);
/** With their tracker. */
export const deleteAimsOf = (t: Tx, space: string, collection: string): void =>
  void t.prepare('DELETE FROM aims WHERE space = ? AND collection = ?').run([space, collection]);
export const deleteDropped = (t: Tx, before: number): void =>
  void t.prepare('DELETE FROM aims WHERE dropped_at < ?').run([before]);
