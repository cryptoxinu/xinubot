import type { Json, JsonObject } from '@xinu/proto';
import { type Swap, swapped } from '../redact/withheld.ts';
import { endLink } from '../sheet-links/purge.ts';
import type { Row, Tx } from '../store/index.ts';
import { findCollection, findRow, isGone, revisionsOf } from '../trackers/rows.ts';
import { settle } from '../trackers/store.ts';
import { type Evidence, type Values, isEmpty } from '../trackers/types.ts';
import type { Changing } from './withdraw-entry.ts';
import { inThreads, isObject, isSame, parsed } from './withdraw-values.ts';

/*
 * The rows of trackers without a value that is noticed late (R-545). A text says its stand-in. A number, a day or an
 * address with a stand-in would be none, so such a field is empty, as after a purge.
 */

interface Changed {
  field: string;
  old: Json;
  /** Undefined: it goes as a whole. */
  next: Json | undefined;
}
/** What of these values has one of the words. */
function changesIn(
  values: Values | null,
  isText: (field: string) => boolean,
  swaps: readonly Swap[],
): Changed[] {
  return Object.entries(values ?? {}).flatMap(([field, old = null]) => {
    const next = swapped<Json>(old, swaps, { whole: 'all' });
    if (isGone(old) || isSame(next, old)) return [];
    return [{ field, old, next: typeof old === 'string' && isText(field) ? next : undefined }];
  });
}
/** The values as they are afterwards. `gone`: what stands for one that went as a whole. */
function without(values: Values, changes: readonly Changed[], gone?: Json): Values {
  const out = Object.entries(values).flatMap(([field, v = null]): [string, Json][] => {
    const change = changes.find((c) => c.field === field && isSame(c.old, v));
    const next = change === undefined ? v : (change.next ?? gone);
    return next === undefined ? [] : [[field, next]];
  });
  return Object.fromEntries(out);
}
/** A field that the tracker does not know any more is read as a text. */
function textsOf(t: Tx, id: string): (field: string) => boolean {
  const row = findRow(t, id);
  const c = row === null ? null : findCollection(t, row.space, row.collection);
  return (field) => (c?.schema.fields.find((f) => f.name === field)?.type ?? 'text') === 'text';
}

/** The row with these changes. One of which nothing is left goes. */
function putRow(t: Tx, id: string, changes: readonly Changed[]): void {
  const row = findRow(t, id);
  if (row === null) return;
  const data = without(row.data, changes);
  if (isSame(data, row.data)) return;
  const isOver = Object.values(data).every(isEmpty);
  // The number of the row stays, as its history, its Undo and the sheet that it follows go by it.
  t.prepare(
    'UPDATE records SET data = ?1, deleted_at = iif(?2, ifnull(deleted_at, updated_at), deleted_at) WHERE id = ?3',
  ).run([JSON.stringify(data), isOver ? 1 : 0, id]);
  settle(t, id);
  // What an app shows of it is read again.
  const { space, collection, rev } = row;
  t.append({ type: 'record.changed', payload: { space, collection, recordId: id, rev } });
}
export function changeRecord({ t }: Changing, x: Row, swaps: readonly Swap[]): void {
  const id = String(x['id']);
  putRow(t, id, changesIn(findRow(t, id)?.data ?? {}, textsOf(t, id), swaps));
}

/**
 * One change of a row, and each copy of the values that it gave: in what stood there before a later change, in what an Undo
 * brought back, and in the row itself.
 */
export function changeRevision({ t, least, tombstone }: Changing, x: Row, swaps: readonly Swap[]): void {
  const [id, recordId] = [String(x['id']), String(x['record_id'])];
  const all = revisionsOf(t, recordId);
  const own = all.find((r) => r.id === id);
  if (own === undefined) return;
  const isText = textsOf(t, recordId);
  // What stood there before is of an earlier change, and an ordinary word was none of the secret then.
  const changes = [...changesIn(own.after, isText, swaps), ...changesIn(own.before, isText, least)];
  const put = t.prepare('UPDATE record_history SET before = ?, after = ?, evidence = ? WHERE id = ?');
  const side = (v: Values | null): string =>
    JSON.stringify(v === null || isGone(v) ? v : without(v, changes, { purged: tombstone }));
  const from = (e: Evidence): Evidence =>
    ({
      ...swapped(e as unknown as JsonObject, swaps, { whole: 'all' }),
      ...{ kind: e.kind, digest: e.digest },
    }) as unknown as Evidence;
  for (const r of all)
    put.run([
      side(r.before),
      side(r.after),
      JSON.stringify(r.id === id ? r.evidence.map(from) : r.evidence),
      r.id,
    ]);
  if (changes.length === 0) return;
  putRow(t, recordId, changes);
  // It came in by a list out of a file, which still has it. A tracker that follows the file would get it back.
  for (const l of t
    .prepare(
      `SELECT space, collection FROM sheet_links
       WHERE EXISTS (SELECT 1 FROM json_each(fills) f WHERE f.value = ?)`,
    )
    .all([own.changeId]))
    endLink(t, l);
}

/** The digest of a text in which the value stood could be tried against guesses. That of a file is its name here. */
export function forgetDigests(t: Tx, threads: readonly string[]): void {
  const go = (v: Json): Json => {
    if (Array.isArray(v)) return v.map(go);
    if (!isObject(v)) return v;
    const isSource = 'observedAt' in v && v['kind'] !== 'file' && typeof v['digest'] === 'string';
    return {
      ...Object.fromEntries(Object.entries(v).map(([name, x]) => [name, go(x)])),
      ...(isSource ? { digest: '' } : {}),
    };
  };
  const list = JSON.stringify(threads);
  for (const [table, column, from] of [
    ['record_history', 'evidence', 'record_history x JOIN runs r ON r.id = x.run_id'],
    [
      'proposals',
      'change',
      "proposals x JOIN runs r ON r.id = x.source ->> '$.runId' AND x.kind = 'tracker_field'",
    ],
  ] as const)
    for (const x of t
      .prepare(
        `SELECT x.id, x.${column} AS v FROM ${from} WHERE r.thread_id ${inThreads} AND json_valid(x.${column})`,
      )
      .all([list])) {
      const next = go(parsed(x['v']));
      if (!isSame(next, parsed(x['v'])))
        t.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`).run([
          JSON.stringify(next),
          String(x['id']),
        ]);
    }
}
