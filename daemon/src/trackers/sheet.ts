import type { Tx } from '../store/index.ts';
import { askOwner } from './proposals.ts';
import type { Keys, RecordStore } from './store.ts';
import { NONE } from '../tools/labels.ts';
import type { Ask, Collection, Evidence, WriteRequest, WriteResult, Written } from './types.ts';

/**
 * Writes what stands in the sheet that the owner keeps and has a tracker follow (L94). No run and no device writes it, and
 * its values are theirs all the same: nothing waits for them on a card. The part of money takes the second row of one
 * payment away with it.
 */
export interface SheetWriter {
  /** One id for all that one step writes. */
  newChange(): string;
  /** Lets a step go by the name of the card that offers its Undo. */
  rename(t: Tx, from: string, to: string): void;
  write(t: Tx, w: Omit<WriteRequest, 'origin' | 'runId' | 'said' | 'deviceId'>, keys?: Keys): WriteResult;
  /** What code finds out about a row, beside what it holds. It is nobody's word, so nothing of it waits on a card. */
  note(t: Tx, w: Omit<WriteRequest, 'origin' | 'runId' | 'said' | 'deviceId'>): WriteResult;
  /** Brings a row back that was removed, with each value from where it was. */
  back(t: Tx, id: string, changeId: string): void;
  remove(
    t: Tx,
    c: Collection,
    w: Pick<WriteRequest, 'labels' | 'evidence'> & { recordId: string; changeId: string },
  ): Written;
  /** The owner has pressed a button that takes this row away, as they would do it in the tracker itself. */
  removeFor(t: Tx, c: Collection, w: { recordId: string; changeId: string; deviceId: string }): Written;
  /** The same for a sheet in which others write as well: its values are nobody's word here. */
  ofOthers(): OthersWriter;
}
/** What would replace a word of the owner, or stand in a field that they decide, waits for `ask`. */
export interface OthersWriter extends Omit<SheetWriter, 'ofOthers' | 'removeFor'> {
  /** One card for all of one step. */
  ask(t: Tx, c: Collection): void;
}
export function sheetWriter(
  store: () => RecordStore,
  proposals: () => Parameters<typeof askOwner>[1],
  now: () => number,
): SheetWriter {
  const own: Omit<SheetWriter, 'ofOthers' | 'removeFor'> = {
    newChange: () => store().newChange(),
    rename: (t, from, to) => store().rename(t, from, to),
    write: (t, w, keys) =>
      store().write(
        t,
        { ...w, origin: 'owner' },
        { isTheirSheet: true, isList: true, ...(keys === undefined ? {} : { keys }) },
      ),
    note: (t, w) => store().write(t, { ...w, origin: 'system' }, { isNote: true }),
    back: (t, id, changeId) => store().back(t, id, changeId),
    remove: (t, c, w) => store().remove(t, c, { ...w, origin: 'owner' }),
  };
  return {
    ...own,
    removeFor(t, c, { deviceId, ...w }) {
      const evidence: Evidence[] = [{ kind: 'owner', ref: deviceId, digest: '', observedAt: now() }];
      const by = { origin: 'owner', labels: NONE, evidence, deviceId } as const;
      return store().remove(t, c, { ...w, ...by }, { directEdit: true });
    },
    ofOthers() {
      const asks: Ask[] = [];
      return {
        ...own,
        write: (t, w, keys) =>
          store().write(
            t,
            { ...w, origin: 'untrusted' },
            { isList: true, asks, ...(keys === undefined ? {} : { keys }) },
          ),
        remove: (t, c, w) => store().remove(t, c, { ...w, origin: 'untrusted' }),
        ask: (t, c) => void askOwner(t, proposals(), c, asks.splice(0), {}),
      };
    },
  };
}
