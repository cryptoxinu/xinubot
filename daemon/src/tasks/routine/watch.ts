import type { Json, JsonObject } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import type { Watch } from '../../scheduler/automation.ts';
import { between, measureOf } from '../ends/measure.ts';
import { type ResultRow, figureOf, textOf } from '../ends/rows.ts';
import type { TaskSource } from '../schema/types.ts';

type Fields = Record<string, string>;
/** What a watch saw the last time. */
export interface Seen {
  v: 1;
  /** What it was seen for: the task, what was asked, and what is watched. Another one begins anew. */
  of: string;
  /** All that was read, also what the owner's rules leave out. */
  rows: Record<string, Fields>;
  /** The places that were read once, and which place each was. Of another one there is nothing to compare with yet. */
  read: Record<string, string>;
  /** The places that nobody could look at, with the reason that the owner was told. */
  open: Record<string, string>;
  /** A row was present but its limit could not be checked. Keep the last comparable reading. */
  unchecked?: string[];
}
export interface Change {
  what: 'new' | 'gone' | 'down' | 'up' | 'other';
  /** The id of its row, as its place calls it. */
  row: string;
  source: string;
  /** Of one that is there still. */
  field?: string;
  was?: string;
  is?: string;
  /** The owner's rules leave its row out from now on (`out`), or did so until now (`in`). */
  crossed?: 'in' | 'out';
}
export const seenFor = (o: { task: string; inputs: Fields; watch: Watch | undefined }): string =>
  canonicalJson({ task: o.task, inputs: o.inputs, watch: (o.watch ?? null) as unknown as Json });

export function readSeen(state: Json, of: string): Seen | null {
  if (typeof state !== 'object' || state === null || Array.isArray(state)) return null;
  const s = state as JsonObject & Partial<Seen>;
  return s.v === 1 && s.of === of && s.rows !== undefined && s.read !== undefined && s.open !== undefined
    ? (s as Seen)
    : null;
}

export const keyOf = (r: ResultRow): string => `${r.source}/${r.id}`;
const parted = (key: string): { source: string; row: string } => {
  const at = key.indexOf('/');
  return { source: key.slice(0, at), row: key.slice(at + 1) };
};
const seenRow = (key: string, fields: Fields): ResultRow => {
  const { source, row } = parted(key);
  return { id: row, source, kind: 'row', fields };
};

/** Whether a figure went down or up. Two that cannot be held against each other are only different. */
function wayOf(was: ResultRow, is: ResultRow, field: string): 'down' | 'up' | 'other' {
  const [x, y] = [figureOf(was, field), figureOf(is, field)];
  const by = x === null || y === null ? null : between(y, x);
  return by === null || by === 0 ? 'other' : by < 0 ? 'down' : 'up';
}
const isSame = (x: string, y: string): boolean => {
  if (x.trim() === y.trim()) return true;
  // "90 EUR" and "90.00 EUR" are the same price.
  const [a, b] = [measureOf(x), measureOf(y)];
  return a !== null && b !== null && /^\s*[\d.,]+(?:\s*[A-Z]{3})?\s*$/.test(x) && between(a, b) === 0;
};
function ofRow(key: string, was: ResultRow, is: ResultRow, field: string | undefined): Change[] {
  const names =
    field === undefined ? [...new Set([...Object.keys(was.fields), ...Object.keys(is.fields)])] : [field];
  return names.flatMap((name): Change[] => {
    const [x, y] = [textOf(was, name) ?? '', textOf(is, name) ?? ''];
    if (isSame(x, y)) return [];
    return [{ what: wayOf(was, is, name), ...parted(key), field: name, was: x, is: y }];
  });
}

const placeOf = ({ origin, page, connection, tool }: TaskSource): string =>
  canonicalJson({
    ...(page === undefined ? {} : { page }),
    ...(origin === undefined ? {} : { origin }),
    ...(connection === undefined ? {} : { connection }),
    ...(tool === undefined ? {} : { tool }),
  });
/** Whether a place was read before, and is the same one still. */
const wasRead = (before: Seen, s: TaskSource): boolean =>
  Object.hasOwn(before.read, s.id) && before.read[s.id] === placeOf(s);

/** A row that comes within the owner's rules is as good as new to them, and one that leaves them as good as gone. */
const isMeant = ({ what, crossed }: Change, only: Watch['only']): boolean =>
  only === undefined ||
  what === only ||
  (only === 'new' && crossed === 'in') ||
  (only === 'gone' && crossed === 'out');

/**
 * What is different from the last time, compared by code (rule 44). A row of a place that nobody could look at this time is
 * not gone: its last ones stay as they were. What a place says at the first look at it is not new. All rows are compared,
 * and `isTold` says which of them the owner wants to hear of: 130 and then 90 went down, also under "at most 125".
 */
export function changesOf(
  before: Seen | null,
  now: readonly ResultRow[],
  o: {
    watch: Watch;
    sources: readonly TaskSource[];
    unread: ReadonlySet<string>;
    unchecked?: ReadonlySet<string>;
    isTold: (row: ResultRow) => boolean;
  },
): Change[] {
  if (before === null) return [];
  const { field, only } = o.watch;
  const known = new Set(o.sources.filter((s) => wasRead(before, s)).map((s) => s.id));
  const is = new Map(now.map((r) => [keyOf(r), r]));
  const all: Change[] = [];
  for (const [key, row] of is) {
    if (!known.has(row.source)) continue;
    const fields = Object.hasOwn(before.rows, key) ? before.rows[key] : undefined;
    if (fields === undefined) {
      if (o.isTold(row)) all.push({ what: 'new', ...parted(key) });
      continue;
    }
    const was = seenRow(key, fields);
    const [then, today] = [o.isTold(was), o.isTold(row)];
    if (!then && !today) continue;
    const crossed = then === today ? {} : ({ crossed: today ? 'in' : 'out' } as const);
    // Why it came within the rules or left them may stand in another field than the one that is watched.
    const named = only === 'new' || only === 'gone' ? undefined : field;
    all.push(...ofRow(key, was, row, named).map((c) => ({ ...c, ...crossed })));
  }
  for (const [key, fields] of Object.entries(before.rows)) {
    const { source } = parted(key);
    if (o.unchecked?.has(key) || is.has(key) || !known.has(source) || o.unread.has(source)) continue;
    if (o.isTold(seenRow(key, fields))) all.push({ what: 'gone', ...parted(key) });
  }
  return all.filter((c) => isMeant(c, only));
}

/** What the next firing compares with. */
export function seenNow(
  of: string,
  before: Seen | null,
  now: readonly ResultRow[],
  {
    sources,
    open,
    unchecked,
  }: { sources: readonly TaskSource[]; open: Record<string, string>; unchecked?: ReadonlySet<string> },
): Seen {
  const stays = new Set(
    sources
      .filter((s) => before !== null && Object.hasOwn(open, s.id) && wasRead(before, s))
      .map((s) => s.id),
  );
  const kept = Object.entries(before?.rows ?? {}).filter(([key]) => {
    const { source } = parted(key);
    return (
      stays.has(source) ||
      (unchecked?.has(key) && before !== null && sources.some((s) => s.id === source && wasRead(before, s)))
    );
  });
  const rows = Object.fromEntries([...kept, ...now.map((r) => [keyOf(r), r.fields] as const)]);
  const read = Object.fromEntries(
    sources.filter((s) => stays.has(s.id) || !Object.hasOwn(open, s.id)).map((s) => [s.id, placeOf(s)]),
  );
  return { v: 1, of, rows, read, open, ...(unchecked?.size ? { unchecked: [...unchecked] } : {}) };
}
