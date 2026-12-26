import type { Tx } from '../store/index.ts';
import type { Keys, RecordStore } from './store.ts';
import type { Collection, WriteRequest, WriteResult, Written } from './types.ts';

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
}
export const sheetWriter = (store: () => RecordStore): SheetWriter => ({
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
});
