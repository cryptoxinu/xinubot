import type { Json, JsonObject } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import type { Watch } from '../../scheduler/automation.ts';
import { between, measureOf } from '../ends/measure.ts';
import { type ResultRow, figureOf, textOf } from '../ends/rows.ts';

type Fields = Record<string, string>;
/** What a watch saw the last time. */
export interface Seen {
  v: 1;
  /** What it was seen for: the task, what was asked, and what is watched. Another one begins anew. */
  of: string;
  rows: Record<string, Fields>;
  /** The places that nobody could look at, with the reason that the owner was told. */
  open: Record<string, string>;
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
}
export const seenFor = (o: { task: string; inputs: Fields; watch: Watch | undefined }): string =>
  canonicalJson({ task: o.task, inputs: o.inputs, watch: (o.watch ?? null) as unknown as Json });

export function readSeen(state: Json, of: string): Seen | null {
  if (typeof state !== 'object' || state === null || Array.isArray(state)) return null;
  const s = state as JsonObject & Partial<Seen>;
  return s.v === 1 && s.of === of && s.rows !== undefined && s.open !== undefined ? (s as Seen) : null;
}

const keyOf = (r: ResultRow): string => `${r.source}/${r.id}`;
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

/**
 * What is different from the last time, compared by code (rule 44). A row of a place that nobody could look at this time is
 * not gone: its last ones stay as they were.
 */
export function changesOf(
  before: Seen,
  now: readonly ResultRow[],
  o: { watch: Watch; unread: ReadonlySet<string> },
): Change[] {
  const { field, only } = o.watch;
  const is = new Map(now.map((r) => [keyOf(r), r]));
  const all: Change[] = [];
  for (const [key, row] of is) {
    const was = Object.hasOwn(before.rows, key) ? before.rows[key] : undefined;
    if (was === undefined) all.push({ what: 'new', ...parted(key) });
    else all.push(...ofRow(key, seenRow(key, was), row, field));
  }
  for (const key of Object.keys(before.rows))
    if (!is.has(key) && !o.unread.has(parted(key).source)) all.push({ what: 'gone', ...parted(key) });
  return only === undefined ? all : all.filter((c) => c.what === only);
}

/** What the next firing compares with. */
export function seenNow(
  of: string,
  before: Seen | null,
  now: readonly ResultRow[],
  open: Record<string, string>,
): Seen {
  const kept = Object.entries(before?.rows ?? {}).filter(([key]) => Object.hasOwn(open, parted(key).source));
  const rows = Object.fromEntries([...kept, ...now.map((r) => [keyOf(r), r.fields] as const)]);
  return { v: 1, of, rows, open };
}
