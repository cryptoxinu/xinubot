import type { Tx } from '../store/index.ts';
import type { Keys, RecordStore } from './store.ts';
import type { Collection, WriteRequest, WriteResult, Written } from './types.ts';

/**
 * Writes what stands in the sheet that the owner keeps and has a tracker follow (L94). No run and no device writes it, and
 * its values are theirs all the same: nothing waits for them on a card.
 */
export interface SheetWriter {
  /** One id for all that one step writes. */
  newChange(): string;
  /** Lets a step go by the name of the card that offers its Undo. */
  rename(t: Tx, from: string, to: string): void;
  write(t: Tx, w: Omit<WriteRequest, 'origin' | 'runId' | 'said' | 'deviceId'>, keys?: Keys): WriteResult;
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
  remove: (t, c, w) => store().remove(t, c, { ...w, origin: 'owner' }),
});
