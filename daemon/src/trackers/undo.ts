import type { Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { requireSafeFigureUndo } from './metric-review.ts';
import { keyFieldsOf } from './receipts.ts';
import { TRIPS } from './domains.ts';
import {
  type Revision,
  countRows,
  deciders,
  findCollection,
  findRow,
  isBlank,
  isGone,
  revisionOf,
  revisionsOf,
} from './rows.ts';
import { type By, type Keys, type RecordStore, inTheWay, withValues } from './store.ts';
import { restoreTripCards } from './trip-card.ts';
import { type Collection, type Evidence, type RowOf, type Written, textOf } from './types.ts';

/** The newest that is neither undone nor an Undo itself: what Undo would take back now. */
export function nextToUndo(revisions: readonly Revision[]): Revision | null {
  const undoes = new Set(revisions.flatMap((x) => x.undoneBy ?? []));
  return revisions.findLast((x) => x.undoneBy === null && !undoes.has(x.id) && !isSourceOnly(x)) ?? null;
}
/** One more place that a row is from, which changed nothing in it: there is nothing to take back. */
const isSourceOnly = ({ before, after }: Revision): boolean =>
  before !== null && after !== null && Object.keys(before).length + Object.keys(after).length === 0;
/** The number of the last revision that changed something. */
const changedAt = (revisions: readonly Revision[]): number =>
  revisions.findLast((x) => !isSourceOnly(x))?.rev ?? 0;
export const holdsGone = (x: Revision): boolean => isBlank(x) || Object.values(x.before ?? {}).some(isGone);

export interface UndoneChange {
  undone: number;
  /** Rows that were changed since, so they stay as they are. */
  left: number;
}

/** `rows`: those that went back. What was changed since is not among them. */
export type UndoneHearer = (t: Tx, changeId: string, rows: ReadonlySet<string>) => void;
/** What an Undo of many rows could not take back, for the notice that offered it. Null: all of it went back. */
export const whatStayed = ({ left }: UndoneChange): string | null =>
  left === 0
    ? null
    : left === 1
      ? 'One row was changed since and stays as it is.'
      : `${left} rows were changed since and stay as they are.`;

/** Undo of rows (rule 6). Only a device of the owner takes something back. */
export class Undo {
  readonly #store: RecordStore;
  /** Takes the file of a tracker away that was made for rows which are gone again (rule 44). */
  readonly #unmake: (t: Tx, c: Collection, by: By) => void;
  readonly #heard: UndoneHearer[] = [];
  constructor(store: RecordStore, unmake: (t: Tx, c: Collection, by: By) => void) {
    this.#store = store;
    this.#unmake = unmake;
  }

  /** Told after a change was taken back as a whole, in the same transaction. */
  onChange(fn: UndoneHearer): void {
    this.#heard.push(fn);
  }

  /** Takes the newest change of a row back. `rev`: the row as the owner saw it. */
  record(t: Tx, w: { id: string; rev: number; deviceId: string }): Written {
    const row = findRow(t, w.id);
    if (row === null) throw new XinuError('not_found', 'there is no such row');
    if (row.rev !== w.rev) throw inTheWay(row, 'changed_since');
    const revisions = revisionsOf(t, w.id);
    const last = nextToUndo(revisions);
    if (last === null)
      throw new XinuError('conflict', 'there is nothing left to undo', { reason: 'nothing_to_undo' });
    const done = this.#back(t, {
      row,
      revisions,
      last,
      changeId: this.#store.newChange(),
      deviceId: w.deviceId,
    });
    this.#emptied(t, row, last.changeId, { deviceId: w.deviceId });
    return done;
  }

  /** Takes the newest change of a row back with every other row that it wrote. */
  together(t: Tx, w: { id: string; rev: number; deviceId: string }): Written & { left?: number } {
    const row = findRow(t, w.id);
    if (row === null) throw new XinuError('not_found', 'there is no such row');
    if (row.rev !== w.rev) throw inTheWay(row, 'changed_since');
    const revisions = revisionsOf(t, w.id);
    const last = nextToUndo(revisions);
    // Something was changed and taken back since, so this row would be left as it is.
    if (last?.rev !== changedAt(revisions))
      throw new XinuError('conflict', 'there is nothing left to undo', { reason: 'nothing_to_undo' });
    const { left } = this.change(t, last.changeId, w.deviceId);
    const rev = findRow(t, w.id)?.rev ?? row.rev;
    return {
      id: w.id,
      rev,
      change: last.before === null ? 'removed' : last.after === null ? 'added' : 'changed',
      ...(left === 0 ? {} : { left }),
    };
  }

  /** Takes back all that one change wrote, as far as nothing was written over it. */
  change(t: Tx, changeId: string, deviceId: string): UndoneChange {
    const all = changeId === '' ? [] : partsOf(t, changeId);
    if (all.length === 0) throw new XinuError('not_found', 'there is no such change');
    const undo = this.#store.newChange();
    // The key of each row is looked for among all of them, so that is read once.
    const keys = new Map<string, Keys>();
    const back = new Set<string>();
    const touched = new Map<string, RowOf>();
    for (const last of all) {
      const row = findRow(t, last.recordId);
      if (row === null) continue;
      const revisions = revisionsOf(t, row.id);
      if (changedAt(revisions) !== last.rev || nextToUndo(revisions)?.id !== last.id || holdsGone(last))
        continue;
      this.#back(t, { row, revisions, last, changeId: undo, deviceId, keys });
      touched.set(row.collection, row);
      back.add(row.id);
    }
    if (touched.size === 0)
      throw new XinuError('conflict', 'all of it was changed since', { reason: 'nothing_to_undo' });
    // One file can have begun two trackers.
    for (const row of touched.values()) this.#emptied(t, row, changeId, { deviceId });
    for (const fn of this.#heard) fn(t, changeId, back);
    return { undone: back.size, left: all.length - back.size };
  }

  #back(
    t: Tx,
    w: {
      row: RowOf;
      revisions: Revision[];
      last: Revision;
      changeId: string;
      deviceId: string;
      keys?: Map<string, Keys>;
    },
  ): Written {
    const { row, last, revisions } = w;
    if (holdsGone(last)) throw new XinuError('not_found', 'what it held was deleted', { reason: 'purged' });
    requireSafeFigureUndo(t, row, last.rev - 1);
    const c = findCollection(t, row.space, row.collection);
    const data = withValues(row.data, last.before ?? {});
    const wasThere = last.before !== null;
    // A row that comes back, or gets its old key back, may find another one in its place.
    if (
      wasThere &&
      c !== null &&
      (last.after === null || keyFieldsOf(c).some((k) => k in (last.before ?? {})))
    ) {
      const name = `${c.space}/${c.slug}`;
      const keys =
        w.keys?.get(name) ??
        this.#store.keys(t, c, w.keys === undefined ? revisions[0]?.evidence : undefined);
      w.keys?.set(name, keys);
      const other = keys.find(data, row.id);
      if (other !== null && other !== row.id)
        throw new XinuError('conflict', 'another row has this key', { reason: 'key_taken', id: other });
    }
    // The values come back with where they were from, so what may be shown and what is deleted later stay right.
    const by = deciders(revisions.filter((x) => x.rev < last.rev));
    const fields = Object.keys(last.before ?? {});
    const from = [...new Set(fields.flatMap((f) => by.get(f) ?? []))];
    const evidence: Evidence[] = from.flatMap((x) =>
      x.evidence.filter((e) => e.field === undefined || fields.includes(e.field)),
    );
    const labels: Labels = from.map((x) => x.labels).reduce(unionLabels, NONE);
    const { rev, revision } = this.#store.revise(t, {
      ...{ id: row.id, data: wasThere ? data : row.data, origin: 'owner', labels, evidence },
      // A row that was added goes; one that was removed comes back as it was.
      before: last.after === null ? null : wasThere ? pick(row.data, fields) : {},
      after: wasThere ? (last.before ?? {}) : null,
      ...{ changeId: w.changeId, deviceId: w.deviceId },
    });
    t.prepare('UPDATE record_history SET undone_by = ? WHERE id = ?').run([revision, last.id]);
    if (wasThere && c !== null) this.#store.restoreReview(t, c, row.id, last.rev - 1);
    if (last.after === null && c?.slug === TRIPS) restoreTripCards(t, c, textOf(data['trip']), row.id);
    return { id: row.id, rev, change: wasThere ? (last.after === null ? 'added' : 'changed') : 'removed' };
  }

  #emptied(t: Tx, at: Pick<RowOf, 'space' | 'collection'>, changeId: string, by: By): void {
    const c = findCollection(t, at.space, at.collection);
    const made = t
      .prepare('SELECT 1 AS n FROM collections WHERE space = ? AND slug = ? AND made_by = ?')
      .get([at.space, at.collection, changeId]);
    if (c !== null && made !== undefined && countRows(t, c) === 0) this.#unmake(t, c, by);
  }
}

const pick = (data: RowOf['data'], fields: readonly string[]): RowOf['data'] =>
  Object.fromEntries(fields.map((f) => [f, data[f] ?? null]));

const partsOf = (r: Reader, changeId: string): Revision[] =>
  r.prepare('SELECT * FROM record_history WHERE change_id = ? ORDER BY id').all([changeId]).map(revisionOf);
