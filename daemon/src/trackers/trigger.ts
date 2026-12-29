import type { Json, JsonObject } from '@xinu/proto';
import { behindOf } from '../engine/behind.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Trigger } from '../scheduler/automation.ts';
import { leadsBack } from '../scheduler/triggers/chain.ts';
import type { BehindKey, FoundFiring, Look, TriggerSource, Watch } from '../scheduler/triggers/port.ts';
import type { Store } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { labelsOfRows } from './query.ts';
import {
  type Revision,
  deciders,
  findCollection,
  findRow,
  isBlank,
  isGone,
  maySee,
  revisionOf,
  revisionsOf,
  rowOf,
} from './rows.ts';
import { fieldIn } from './schema.ts';
import { requireSight } from './store.ts';
import { type Collection, type RowOf, isEmpty } from './types.ts';
import { folded, same, shown } from './values.ts';

type TrackerTrigger = Extract<Trigger, { kind: 'tracker' }>;
type When = TrackerTrigger['when'];

/** What the keys of these firings begin with. Behind it stands the change: its tracker, its name and the run that made it. */
export const ROW_KEY = 'r';
/** So many events are gone through at once. */
const PAGE = 5000;
/**
 * So many changes at one look. The watcher writes that many together with the new place, so a change of several rows is never
 * known by half after a crash.
 */
const MOST_CHANGES = 100;
/** So many rows are handed over, and how many there are is said beside them. */
const MOST_ROWS = 200;

/** Rows that were added, changed or removed, each found by the event that was written with it (rule 37). */
export function trackerSource(p: { store: () => Pick<Store, 'readTx'> }): TriggerSource<TrackerTrigger> {
  return {
    everyMinutes: () => null,
    check(r, w) {
      requireWhen(sightOf(r, w), w.trigger.when);
    },
    begin: (r) => ({ seq: newest(r) }),
    poll: (w, state) => Promise.try(() => p.store().readTx((r) => look(r, w, state as { seq: number }))),
    recheck(r, w, keys, at) {
      const c = findCollection(r, w.space, w.trigger.collection);
      if (c === null || !maySee(r, c, w.bot)) return { keys: [] };
      const { when } = w.trigger;
      const still = keys.flatMap((key) => {
        const changed = changeOf(r, key, when).filter((x) => holds(r, w, c, x, at));
        return changed.length === 0 ? [] : [{ key, changed }];
      });
      const eventKeys = still.map((s) => s.key);
      if (at === 'delivery' || still.length === 0) return { keys: eventKeys };
      const changed = new Set(still.flatMap((s) => s.changed.map((x) => x.recordId)));
      const all = rowsNow(r, c, when);
      // Those that started it stand first, so that none of them is cut off.
      const isNew = (x: RowOf): boolean => changed.has(x.id);
      const rows = [...all.filter(isNew), ...all.filter((x) => !isNew(x))].slice(0, MOST_ROWS);
      return {
        keys: [],
        eventKeys,
        events: [{ tracker: c.slug, op: when.op, count: all.length, rows: rows.map(toldOf(changed)) }],
        labels: labelsOfRows(r, c, rows),
      };
    },
  };
}
/** The run that wrote what a key is of, or those for which code did, as out of a sheet that they had changed (L94). */
export const runBehindRow: BehindKey = (r, key) =>
  runsOf(r, { runId: runIn(key), changeId: partsOf(key)[2] ?? '' });
const runsOf = (r: Reader, { runId, changeId }: Pick<Revision, 'runId' | 'changeId'>): string[] =>
  runId === null ? behindOf(r, changeId) : [runId];

const toldOf =
  (changed: ReadonlySet<string>) =>
  ({ id, rev, data }: RowOf): JsonObject => ({
    ...{ id, rev, data },
    ...(changed.has(id) ? { changed: true } : {}),
  });
const newest = (r: Reader): number =>
  Number(r.prepare('SELECT max(seq) AS seq FROM events').get([])?.['seq'] ?? 0);
/** A private tracker is not there for a bot that may not see it (L24, rule 39). */
const sightOf = (r: Reader, { space, bot, trigger }: Watch<TrackerTrigger>): Collection =>
  requireSight(r, findCollection(r, space, trigger.collection), trigger.collection, bot);

function requireWhen(c: Collection, { field, equals }: When): void {
  const refuse = (what: string, at: 'field' | 'equals'): never => {
    throw new XinuError('invalid_argument', what, { field: `trigger.when.${at}` });
  };
  if (field === undefined) {
    if (equals !== undefined) refuse('say in `field` which one has this value', 'field');
    return;
  }
  const f = fieldIn(c, field);
  if (f === undefined) return refuse(`the tracker ${c.slug} has no field "${field}"`, 'field');
  if (equals === undefined || equals.trim() === '') return;
  // Nothing would ever start it, and nobody would be told why.
  if (f.type === 'select' && f.options?.some((o) => folded(o) === folded(equals)) !== true)
    refuse(`${field} is one of ${(f.options ?? []).join(', ')}`, 'equals');
  if (f.type === 'number' && !Number.isFinite(Number(equals))) refuse(`${field} is a number`, 'equals');
}

// -- What has happened

function look(r: Reader, w: Watch<TrackerTrigger>, { seq }: { seq: number }): Look {
  const c = sightOf(r, w);
  const last = newest(r);
  let to = Math.min(last, seq + PAGE);
  const changes = new Map<string, Revision[]>();
  const rows = r
    .prepare(
      `SELECT e.seq, h.* FROM events e JOIN record_history h
         ON h.record_id = e.payload ->> 'recordId' AND h.rev = e.payload ->> 'rev'
       WHERE e.seq > ? AND e.seq <= ? AND e.type = 'record.changed'
         AND e.payload ->> 'space' = ? AND e.payload ->> 'collection' = ? ORDER BY e.seq`,
    )
    .all([seq, to, c.space, c.slug]);
  for (const row of rows) {
    const x = revisionOf(row);
    if (!fits(r, x, w.trigger.when)) continue;
    const key = keyOf(c, x);
    if (changes.has(key)) continue;
    if (changes.size === MOST_CHANGES) {
      to = Number(row['seq']) - 1;
      break;
    }
    // The rows of one file are one change, and one piece of work. All of them count, also those that this look does not reach:
    // the next one finds the same key, and that starts nothing again.
    changes.set(key, changeOf(r, key, w.trigger.when));
  }
  return {
    firings: [...changes].map(([key, change]) => firingOf(r, c, w.trigger.when, { key, change })),
    state: { seq: to },
    ...(to < last ? { more: true as const } : {}),
  };
}
/** It names rows and holds nothing of them: what they are is read when the work begins. */
function firingOf(
  r: Reader,
  c: Collection,
  { op }: When,
  { key, change }: { key: string; change: readonly Revision[] },
): FoundFiring {
  const ids = [...new Set(change.map((x) => x.recordId))];
  return {
    key,
    event: { tracker: c.slug, op, count: ids.length, records: ids.slice(0, MOST_ROWS) },
    labels: change.map((x) => x.labels).reduce(unionLabels, labelsOfRows(r, c, [])),
    byRun: runBehindRow(r, key),
  };
}

/** What a revision did to its row. One that brings a row back adds it. Null: what it held was deleted. */
function opOf(x: Revision): When['op'] | null {
  if (isBlank(x)) return null;
  return x.after === null ? 'removed' : x.before === null ? 'created' : 'updated';
}
/** Whether this change is one that is waited for, by what the row held right after it. */
function fits(r: Reader, x: Revision, when: When): boolean {
  if (opOf(x) !== when.op) return false;
  const { field } = when;
  if (when.op === 'updated' && !changes(x, field)) return false;
  if (field === undefined) return true;
  if (when.op === 'updated' && !Object.hasOwn(x.after ?? {}, field)) return false;
  const then = deciders(revisionsOf(r, x.recordId).filter((y) => y.rev <= x.rev));
  return hasValue(then.get(field)?.after?.[field], when);
}
/** Whether it did more than make a value that stood there already the word of the owner. */
const changes = (x: Revision, field: string | undefined): boolean =>
  isBlank(x) ||
  Object.entries(x.after ?? {}).some(
    ([f, v]) => (field === undefined || f === field) && (isGone(v) || !same(x.before?.[f] ?? null, v)),
  );
/** Of a changed field any value will do, an empty one too, unless one is named. */
function hasValue(v: Json | undefined, { op, equals }: When): boolean {
  if (isGone(v)) return false;
  if (equals === undefined) return op === 'updated' || !isEmpty(v);
  if (isEmpty(v)) return equals.trim() === '';
  if (typeof v === 'number') return equals.trim() !== '' && Number(equals) === v;
  return folded(shown(v)) === folded(equals);
}

// -- What still holds of it

/** A revision from before changes had names is a change of its own. */
const keyOf = ({ space, slug }: Pick<Collection, 'space' | 'slug'>, x: Revision): string =>
  `${ROW_KEY}:${[space, slug, x.changeId === '' ? x.id : x.changeId, x.runId ?? ''].join('/')}`;
const partsOf = (key: string): string[] => key.slice(ROW_KEY.length + 1).split('/');
const runIn = (key: string): string | null => {
  const run = partsOf(key)[3] ?? '';
  return run === '' ? null : run;
};
/** All that is waited for of the change that a key is of. */
function changeOf(r: Reader, key: string, when: When): Revision[] {
  const [space = '', slug = '', name = ''] = partsOf(key);
  return r
    .prepare(
      `SELECT h.* FROM record_history h JOIN records x ON x.id = h.record_id
       WHERE x.space = ?1 AND x.collection = ?2 AND h.run_id IS ?4
         AND (h.change_id = ?3 OR (h.id = ?3 AND h.change_id = '')) ORDER BY h.id`,
    )
    .all([space, slug, name, runIn(key)])
    .map(revisionOf)
    .filter((x) => fits(r, x, when));
}
/** Whether a row is now as the trigger wants it. One that was deleted for good is no removed row that can be shown. */
const isAsWanted = ({ data, deletedAt }: RowOf, when: When): boolean =>
  (when.op === 'removed' ? deletedAt !== null && Object.keys(data).length > 0 : deletedAt === null) &&
  (when.field === undefined || hasValue(data[when.field], when));
function holds(
  r: Reader,
  w: Watch<TrackerTrigger>,
  c: Collection,
  x: Revision,
  at: 'start' | 'delivery',
): boolean {
  const row = findRow(r, x.recordId);
  if (row === null || row.space !== c.space || row.collection !== c.slug) return false;
  const { when } = w.trigger;
  if (isAsWanted(row, when)) return true;
  if (at === 'start') return false;
  // The work itself may have moved the row on, and that is no reason to keep its result back. Whoever else has a part in
  // where it stands now has the last word.
  const moved = revisionsOf(r, row.id).filter((y) => y.rev > x.rev && bearsOn(y, when));
  return moved.length > 0 && moved.every((y) => runsOf(r, y).some((run) => leadsBack(r, w, run)));
}
/** Whether a revision has a say in whether its row is as the trigger wants it. */
const bearsOn = ({ before, after }: Revision, { field }: When): boolean =>
  before === null || after === null || (field !== undefined && Object.hasOwn(after, field));

/** A row counts when such a change was made to it at some time. */
const WRITTEN: Readonly<Record<When['op'], string>> = {
  created: "h.before = 'null' AND h.after <> 'null'",
  updated: "h.before <> 'null' AND h.after <> 'null'",
  removed: "h.after = 'null'",
};
/** The rows that are now as the trigger wants them, the last changed first. So one that nobody was told of is there, too. */
function rowsNow(r: Reader, c: Collection, when: When): RowOf[] {
  return r
    .prepare(
      `SELECT x.* FROM records x WHERE x.space = ?1 AND x.collection = ?2 AND EXISTS (
         SELECT 1 FROM record_history h WHERE h.record_id = x.id AND ${WRITTEN[when.op]}
           AND (?3 IS NULL OR EXISTS (SELECT 1 FROM json_each(h.after) j WHERE j.key = ?3)))
       ORDER BY x.updated_at DESC, x.id`,
    )
    .all([c.space, c.slug, when.op === 'updated' ? (when.field ?? null) : null])
    .map(rowOf)
    .filter((row) => isAsWanted(row, when));
}
