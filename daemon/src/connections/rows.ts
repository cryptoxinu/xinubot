import type { JsonObject } from '@xinu/proto';
import { type Reader, epochOf } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Row, Tx } from '../store/index.ts';
import { letGoOfReplies } from '../voices/reply-to.ts';
import type { Account, ConnectionState } from './types.ts';

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** `known`: the config of this row, for whoever has read the same text already. */
export function accountOf(
  r: Row,
  known: () => JsonObject = () => JSON.parse(String(r['config'])) as JsonObject,
): Account {
  const config = known();
  const c = config['connection'];
  // Rows of other parts, and of tests, may say less than ours do.
  const own = isObject(c) && typeof c['service'] === 'string' && typeof c['inForce'] === 'number';
  return {
    ...{ id: String(r['id']), space: String(r['space']), kind: String(r['kind']), label: String(r['label']) },
    ...{ state: String(r['state']) as Account['state'], paused: r['paused'] === 1 },
    identityKey: r['identity_key'] === null ? null : String(r['identity_key']),
    ...{ binding: Number(r['binding']), generation: Number(r['generation']), rev: Number(r['rev']) },
    ...{ config, connection: own ? (c as unknown as ConnectionState) : null },
  };
}

export function findRow(r: Reader, id: string): Account | null {
  const row = r.prepare('SELECT * FROM accounts WHERE id = ?').get([id]);
  return row === undefined ? null : accountOf(row);
}
export function rowOf(r: Reader, id: string): Account {
  return findRow(r, id) ?? gone();
}
export const gone = (): never => {
  throw new XinuError('not_found', 'there is no such account');
};
export const allRows = (r: Reader): Account[] =>
  r
    .prepare('SELECT * FROM accounts ORDER BY id')
    .all([])
    .map((x) => accountOf(x));
/** The rows of the parts of this suite. */
export const partRows = (r: Reader, suite: string): Account[] =>
  r
    .prepare("SELECT * FROM accounts WHERE json_extract(config, '$.connection.suite') = ? ORDER BY id")
    .all([suite])
    .map((x) => accountOf(x));
/** The row that holds the bundle and the identity: that of the suite, or its own. */
export function rootOf(r: Reader, a: Account): Account {
  const suite = a.connection?.suite;
  return suite === undefined ? a : rowOf(r, suite);
}
/**
 * Names the one sign-in that is in force for this row. What was read under it says nothing of the next one, also when the same
 * person signs in again, and nothing after a restore. `binding` alone names the person.
 */
export function signInOf(r: Reader, a: Account): string {
  const root = rootOf(r, a);
  return `${epochOf(r)}.${root.binding}.${stateOf(root).inForce}`;
}
/**
 * The one rule for work that belongs to one sign-in: whoever has signed in since, be it the same person, had not been asked
 * what was asked of the one before. Throws once it is over.
 */
export function mustBeSignIn(r: Reader, a: Account, signIn: string): void {
  if (signInOf(r, a) !== signIn) throw new XinuError('superseded', 'it was signed in again since');
}
export const isRoot = (a: Account): boolean => a.connection?.suite === undefined;
export function holderOf(r: Reader, identity: string): Account | null {
  const row = r.prepare('SELECT * FROM accounts WHERE identity_key = ?').get([identity]);
  return row === undefined ? null : accountOf(row);
}

/** The state of our part of a row. For one that somebody else made, one is begun. */
export const stateOf = (a: Account): ConnectionState =>
  a.connection ?? { service: a.kind, inForce: a.state === 'ok' ? 1 : 0, since: 0, deadlines: [] };

export type RowPatch = Partial<
  Pick<Account, 'space' | 'label' | 'state' | 'paused' | 'identityKey' | 'binding'>
> & {
  /** Raises `generation`: every answer that is still on its way is dropped then. */
  ends?: true;
  /** Of the lane whose rows these are, beside `connection`. What it does not name stays; undefined goes. */
  config?: JsonObject;
  connection?: { [K in keyof ConnectionState]?: ConnectionState[K] | undefined };
};

/** Whether the sign-in in force allows this part. One that was allowed by a sign-in before that has its number. */
export const isCovered = (part: Account, root: Account): boolean =>
  stateOf(part).inForce > 0 && stateOf(part).inForce === stateOf(root).inForce;

/** Begun, and never connected. */
export const isUnfinished = (a: Account): boolean =>
  a.connection !== null && a.state === 'needs_sign_in' && a.connection.inForce === 0;

/**
 * The only way in which a row changes. Each change raises `rev` and is told in the same transaction, so that the other
 * app reads it again (rule 28).
 */
export function changeRow(t: Tx, clock: Clock, id: string, p: RowPatch): Account {
  const before = rowOf(t, id);
  const { connection = {}, ends, config = {}, ...columns } = p;
  const state = { ...stateOf(before), ...connection } as ConnectionState & Record<string, unknown>;
  for (const [k, v] of Object.entries(state)) if (v === undefined) delete state[k];
  // A try that nobody finished counts from the last time that somebody went on with it.
  if ((columns.state !== undefined && columns.state !== before.state) || isUnfinished(before))
    state.since = clock.now();
  // A name at the service is a text from outside.
  if (typeof connection.shown === 'string') state.shown = t.clean(connection.shown, null);
  const after: Account = {
    ...{ ...before, ...columns, connection: state, rev: before.rev + 1 },
    generation: before.generation + (ends === true ? 1 : 0),
    config: { ...before.config, ...config, connection: state as unknown as JsonObject },
  };
  t.prepare(
    `UPDATE accounts SET space = ?, label = ?, state = ?, paused = ?, identity_key = ?, binding = ?, generation = ?,
       rev = ?, config = ? WHERE id = ?`,
  ).run([
    ...[after.space, t.clean(after.label, null), after.state, after.paused ? 1 : 0, after.identityKey],
    ...[after.binding, after.generation, after.rev, JSON.stringify(after.config), id],
  ]);
  t.append({ type: 'connection.changed', payload: { accountId: id, rev: after.rev } });
  const word = healthWord(after);
  if (word !== healthWord(before) && after.state !== 'removing')
    t.append({ type: 'health.changed', payload: { component: `connection:${id}`, state: word } });
  return after;
}
const healthWord = (a: Account): string =>
  a.state === 'ok' ? (a.connection?.reason === undefined ? 'ok' : 'degraded') : a.state;

export function insertRow(
  t: Tx,
  clock: Clock,
  a: Pick<Account, 'id' | 'space' | 'kind' | 'label'> & {
    config: JsonObject;
    /** Null: another part looks after this row, as after a sign-in at a provider of models. */
    connection: ConnectionState | null;
    state?: 'ok';
  },
): Account {
  const { connection, state = 'needs_sign_in' } = a;
  const config = {
    ...a.config,
    ...(connection === null ? {} : { connection: connection as unknown as JsonObject }),
  };
  t.prepare(
    `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
     VALUES (?, ?, ?, ?, ?, 0, 1, 1, 1, ?, ?)`,
  ).run([a.id, a.space, a.kind, t.clean(a.label, null), state, JSON.stringify(config), clock.now()]);
  t.append({ type: 'connection.changed', payload: { accountId: a.id, rev: 1 } });
  return rowOf(t, a.id);
}

export function deleteRow(t: Tx, a: Account): void {
  t.prepare('DELETE FROM cursors WHERE account_id = ?').run([a.id]);
  t.prepare('DELETE FROM accounts WHERE id = ?').run([a.id]);
  letGoOfReplies(t, [a.id]);
  // An app that hears of a row which is not in the list any more takes it out of its own.
  t.append({ type: 'connection.changed', payload: { accountId: a.id, rev: a.rev + 1 } });
}

/** The generations under which something began (rule 46). */
export type Stamp = ReadonlyMap<string, number>;
export const stampOf = (rows: readonly Account[]): Stamp => new Map(rows.map((a) => [a.id, a.generation]));
export const stillHolds = (r: Reader, s: Stamp): boolean =>
  [...s].every(([id, generation]) => findRow(r, id)?.generation === generation);
