import type { Json, JsonObject, Labels, Origin } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { primaryOf } from '../policy/settings.ts';
import type { Row } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { type Collection, type Evidence, type RowOf, type Schema, type Values, isEmpty } from './types.ts';
import { shown } from './values.ts';

const parsed = (v: unknown): Json => {
  try {
    return JSON.parse(String(v)) as Json;
  } catch {
    return null;
  }
};
const objectOf = (v: Json): JsonObject => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v : {});

/** What stands in the place of a value that was deleted. */
export const isGone = (v: Json | undefined): boolean =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && typeof v['purged'] === 'string';

function collectionOf(row: Row): Collection | null {
  const schema = objectOf(parsed(row['schema']));
  // A tracker whose words were deleted has none until its file is read again.
  if (!Array.isArray(schema['fields'])) return null;
  const views = parsed(row['views']);
  return {
    ...{ space: String(row['space']), slug: String(row['slug']) },
    schema: { ...(schema as unknown as Schema), views: (Array.isArray(views) ? views : []) as never },
  };
}
export function findCollection(r: Reader, space: string, slug: string): Collection | null {
  const row = r.prepare('SELECT * FROM collections WHERE space = ? AND slug = ?').get([space, slug]);
  return row === undefined ? null : collectionOf(row);
}
export const collectionsIn = (r: Reader, space?: string): Collection[] =>
  r
    .prepare('SELECT * FROM collections WHERE ?1 IS NULL OR space = ?1 ORDER BY space, slug')
    .all([space ?? null])
    .flatMap((row) => collectionOf(row) ?? []);
/** Whose word its file is. */
export const originIn = (r: Reader, c: Pick<Collection, 'space' | 'slug'>): Origin | null => {
  const row = r.prepare('SELECT origin FROM collections WHERE space = ? AND slug = ?').get([c.space, c.slug]);
  return row === undefined ? null : (String(row['origin']) as Origin);
};
/** Whether the names of its fields came from outside, so that whoever reads them has read that. */
export const isFromOutside = (r: Reader, c: Pick<Collection, 'space' | 'slug'>): boolean =>
  originIn(r, c) === 'untrusted';

/** Rule 39: only its writers and the first bot know of a private one. */
export const maySee = (r: Reader, { schema }: Collection, bot: string): boolean =>
  !schema.private || schema.writers.includes(bot) || primaryOf(r) === bot;

export const labelsIn = (v: unknown): Labels => ({ ...NONE, ...objectOf(parsed(v)) });
export function rowOf(row: Row): RowOf {
  const data = objectOf(parsed(row['data']));
  return {
    ...{ id: String(row['id']), space: String(row['space']), collection: String(row['collection']) },
    ...{ data: isGone(data) ? {} : data, rev: Number(row['rev']), origin: String(row['origin']) as Origin },
    ...{ labels: labelsIn(row['labels']), updatedAt: Number(row['updated_at']) },
    deletedAt: typeof row['deleted_at'] === 'number' ? row['deleted_at'] : null,
  };
}
export function findRow(r: Reader, id: string): RowOf | null {
  const row = r.prepare('SELECT * FROM records WHERE id = ?').get([id]);
  return row === undefined ? null : rowOf(row);
}
/** The rows that are there, the oldest first. */
export const liveRows = (r: Reader, c: Pick<Collection, 'space' | 'slug'>): RowOf[] =>
  r
    .prepare('SELECT * FROM records WHERE space = ? AND collection = ? AND deleted_at IS NULL ORDER BY id')
    .all([c.space, c.slug])
    .map(rowOf);
export const countRows = (r: Reader, c: Pick<Collection, 'space' | 'slug'>): number =>
  Number(
    r
      .prepare('SELECT count(*) AS n FROM records WHERE space = ? AND collection = ? AND deleted_at IS NULL')
      .get([c.space, c.slug])?.['n'] ?? 0,
  );

/** What a row is called: what its key holds. */
export function titleOf(c: Collection | null, data: Values): string {
  const names = (c?.schema.key ?? Object.keys(data)).filter((k) => !isEmpty(data[k]) && !isGone(data[k]));
  return names.map((k) => shown(data[k])).join(', ') || '(no name)';
}

export interface Revision {
  id: string;
  recordId: string;
  rev: number;
  /** Null: there was no row. */
  before: Values | null;
  /** Null: there is no row any more. */
  after: Values | null;
  evidence: Evidence[];
  stepConfirmedAt?: number;
  undoneBy: string | null;
  runId: string | null;
  deviceId: string | null;
  changeId: string;
  origin: Origin;
  labels: Labels;
  at: number;
}
/** What it held was deleted, all of it. */
export const isBlank = (x: Pick<Revision, 'before' | 'after'>): boolean =>
  isGone(x.before ?? undefined) || isGone(x.after ?? undefined);

export function revisionOf(row: Row): Revision {
  const side = (v: Json): Values | null => (v === null ? null : objectOf(v));
  const evidence = parsed(row['evidence']);
  const text = (name: string): string | null => {
    const v = row[name];
    return typeof v === 'string' ? v : null;
  };
  return {
    ...{ id: String(row['id']), recordId: String(row['record_id']), rev: Number(row['rev']) },
    ...{ before: side(parsed(row['before'])), after: side(parsed(row['after'])) },
    evidence: (Array.isArray(evidence) ? evidence : []) as unknown as Evidence[],
    ...(typeof row['step_confirmed_at'] === 'number' ? { stepConfirmedAt: row['step_confirmed_at'] } : {}),
    ...{ undoneBy: text('undone_by'), runId: text('run_id'), deviceId: text('device_id') },
    ...{ changeId: String(row['change_id'] ?? ''), origin: String(row['origin']) as Origin },
    ...{ labels: labelsIn(row['labels']), at: Number(row['at']) },
  };
}
/** The oldest first. */
export const revisionsOf = (r: Reader, recordId: string): Revision[] =>
  r
    .prepare('SELECT * FROM record_history WHERE record_id = ? ORDER BY rev, id')
    .all([recordId])
    .map(revisionOf);

/** For each field the revision that gave it what it holds, also when that is nothing. */
export function deciders(revisions: readonly Revision[]): Map<string, Revision> {
  const by = new Map<string, Revision>();
  for (const x of revisions) if (!isBlank(x)) for (const f of Object.keys(x.after ?? {})) by.set(f, x);
  return by;
}
/** Whose word a row is, and what it may be shown to: what its values bring, and nothing of those it had before. */
export function standing(
  data: Values,
  by: ReadonlyMap<string, Revision>,
): { origin: Origin; labels: Labels } {
  const of = [...new Set(Object.keys(data).flatMap((f) => (isEmpty(data[f]) ? [] : (by.get(f) ?? []))))];
  const origins = new Set(of.map((x) => (x.labels.untrusted ? 'untrusted' : x.origin)));
  return {
    origin: WEAKEST.find((o) => origins.has(o)) ?? 'system',
    labels: of.map((x) => x.labels).reduce(unionLabels, NONE),
  };
}
const WEAKEST: readonly Origin[] = ['untrusted', 'imported', 'agent', 'system', 'owner'];
