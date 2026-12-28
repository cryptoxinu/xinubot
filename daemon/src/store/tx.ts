import type { ErrorCode, EventType, Json, JsonObject, Labels, Origin } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { IdPrefix } from '../ids.ts';
import type { Clock, Redactor } from '../ports.ts';
import type { Whose } from '../redact/withheld.ts';
import type { Access, Row, SqlDriver, Statement } from './driver.ts';

export interface EventRow {
  seq: number;
  threadId?: string;
  tseq?: number;
  type: EventType;
  payload: Json;
  at: number;
}
export interface OwnerStateRow {
  key: string;
  rev: number;
  stateSeq: number;
  deviceId: string;
  at: number;
  value: Json | null;
}

/** One open transaction, as the parts of the store see it. */
export interface Open {
  db: SqlDriver;
  clock: Clock;
  redactor: Redactor;
  newId: (p: IdPrefix) => string;
  events: EventRow[];
  states: OwnerStateRow[];
  /** Set when something that the inbox counts was written. */
  inboxTouched: boolean;
  afterCommit: (() => void)[];
  afterRollback: (() => void)[];
  live: boolean;
  /** Set while a read runs inside this transaction. */
  reading: boolean;
}

export function fail(code: ErrorCode, message: string, details?: JsonObject): never {
  throw new XinuError(code, message, details);
}

export const isObject = (v: unknown): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Stops a use of the transaction that is too late, or that would change what a read is looking at. */
export function usable(o: Pick<Open, 'live' | 'reading'>): void {
  if (!o.live) fail('conflict', 'the transaction has ended');
  if (o.reading) fail('conflict', 'nothing is written while a read is under way');
}

/**
 * Runs an operation that writes more than once. When it throws, all it did is undone, so a caller that catches the
 * error does not commit half of it.
 */
export function whole<T>(o: Open, fn: () => T): T {
  const { inboxTouched } = o;
  const [events, states] = [o.events.length, o.states.length];
  const [committed, undone] = [o.afterCommit.length, o.afterRollback.length];
  try {
    return o.db.savepoint(fn);
  } catch (e) {
    o.events.length = events;
    o.states.length = states;
    o.afterCommit.length = committed;
    // What the operation left outside the database has to go however the transaction ends.
    o.afterCommit.push(...o.afterRollback.slice(undone));
    o.inboxTouched = inboxTouched;
    throw e;
  }
}

/** For a row as it is written: every listener gets the same one, so nobody may change it, the caller neither. */
export function deepFreeze<T>(v: T): T {
  if (typeof v !== 'object' || v === null || Object.isFrozen(v)) return v;
  Object.freeze(v);
  for (const x of Object.values(v)) deepFreeze(x);
  return v;
}

/** Every place that holds text goes through here on its way to the disk. */
export const cleaned = (o: Open, v: Json, whose: Whose): Json =>
  o.redactor.redactJson(v, 'store', whose).value;

export function unionLabels(a: Labels, b: Labels): Labels {
  const both = (x: string[], y: string[]): string[] => [...new Set([...x, ...y])].sort();
  const ownFiles = (a.untrusted || b.untrusted) && [a, b].every((l) => !l.untrusted || l.ownFiles === true);
  return {
    spaces: both(a.spaces, b.spaces),
    private: a.private || b.private,
    untrusted: a.untrusted || b.untrusted,
    privateSources: both(a.privateSources, b.privateSources),
    // Whoever says nothing of it has read something from outside.
    ...(ownFiles ? { ownFiles } : {}),
  };
}

/** For callers without type checks too: origin and labels have no default. */
export function requireOrigin(origin: Origin): Origin {
  if (!['owner', 'agent', 'untrusted', 'imported', 'system'].includes(origin))
    fail('invalid_argument', 'an origin is required');
  return origin;
}
export function requireLabels(l: Labels): Labels {
  const lists = (v: unknown): boolean => Array.isArray(v) && v.every((x) => typeof x === 'string');
  if (
    !isObject(l) ||
    !lists(l.spaces) ||
    !lists(l.privateSources) ||
    typeof l.private !== 'boolean' ||
    typeof l.untrusted !== 'boolean' ||
    !['undefined', 'boolean'].includes(typeof l.ownFiles)
  ) {
    fail('invalid_argument', 'labels are required');
  }
  return l;
}

/**
 * What other modules may do through `prepare`. The tables whose text must pass the redactor, or that have a mirror or
 * an order to keep, are written by the store's own functions alone, so that no other way in exists.
 */
const OWN_ROWS = new Set([
  'events',
  'messages',
  'messages_fts',
  'file_refs',
  'file_records',
  'cards',
  'owner_state',
  'client_ops',
  'blobs',
]);
/** The columns of those tables that another module may change. */
const SHARED_COLUMNS: Readonly<Record<string, readonly string[]>> = { messages: ['run_id', 'proof'] };
/** A step or a session that another module takes away takes its records with it. Only a migration makes a trigger. */
const OF_HOLDER = /^file_records_of_/;
export const MODULE_ACCESS: Access = {
  mayWrite: (table, column, by) => {
    if (!OWN_ROWS.has(table)) return !/^(sqlite_|messages_fts)/.test(table);
    if (table === 'file_records') return by !== null && OF_HOLDER.test(by);
    return column !== null && SHARED_COLUMNS[table]?.includes(column) === true;
  },
  mayRead: (table) => table !== 'owner_state',
};
export const READ_ONLY: Access = { mayWrite: () => false, mayRead: MODULE_ACCESS.mayRead };

/** A statement that works only while its transaction is open. */
export function bound(o: Pick<Open, 'live' | 'reading'>, s: Statement): Statement {
  const check = <T>(fn: () => T): T => {
    usable(o);
    return fn();
  };
  return {
    run: (p) => check(() => s.run(p)),
    get: (p) => check(() => s.get(p)),
    all: (p) => check(() => s.all(p)),
  };
}

export const text = (r: Row, c: string): string => r[c] as string;
export const num = (r: Row, c: string): number => r[c] as number;
export const json = (r: Row, c: string): Json => JSON.parse(r[c] as string) as Json;
/** `{name: value}`, or nothing when the column is null. */
export const maybe = <K extends string>(name: K, v: unknown): Partial<Record<K, string>> =>
  v === null || v === undefined ? {} : ({ [name]: v } as Record<K, string>);
