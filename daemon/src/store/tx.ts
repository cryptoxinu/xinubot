import type { ErrorCode, EventType, Json, JsonObject, Labels, Origin } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { IdPrefix } from '../ids.ts';
import type { Clock, Redactor } from '../ports.ts';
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
}

export function fail(code: ErrorCode, message: string, details?: JsonObject): never {
  throw new XinuError(code, message, details);
}

export const isObject = (v: unknown): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Every place that holds text goes through here on its way to the disk. */
export const cleaned = (o: Open, v: Json): Json => o.redactor.redactJson(v, 'store').value;

export function unionLabels(a: Labels, b: Labels): Labels {
  const both = (x: string[], y: string[]): string[] => [...new Set([...x, ...y])].sort();
  return {
    spaces: both(a.spaces, b.spaces),
    private: a.private || b.private,
    untrusted: a.untrusted || b.untrusted,
    privateSources: both(a.privateSources, b.privateSources),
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
    typeof l.untrusted !== 'boolean'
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
  'cards',
  'owner_state',
  'client_ops',
  'blobs',
]);
const OWN_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  messages: ['id', 'blocks', 'origin', 'role', 'thread_id'],
};
export const MODULE_ACCESS: Access = {
  mayWrite: (table, column) => {
    if (!OWN_ROWS.has(table)) return !/^(sqlite_|messages_fts)/.test(table);
    return column !== null && table in OWN_COLUMNS && OWN_COLUMNS[table]?.includes(column) === false;
  },
  mayRead: (table) => table !== 'owner_state',
};
export const READ_ONLY: Access = { mayWrite: () => false, mayRead: MODULE_ACCESS.mayRead };

/** A statement that works only while its transaction is open. */
export function bound(o: { live: boolean }, s: Statement): Statement {
  const check = <T>(fn: () => T): T => {
    if (!o.live) fail('conflict', 'the transaction has ended');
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
