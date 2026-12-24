import { DocFiles } from '../../src/documents/index.ts';
import type { Host } from '../../src/host.ts';
import { idMaker } from '../../src/ids.ts';
import { PictureIndex } from '../../src/pictures/index.ts';
import { PictureRows } from '../../src/pictures/rows.ts';

/** Where a purge finds what is kept of files and pictures, for a test of the memory that reads neither. */
export function filePlaces(h: Host): void {
  const { clock } = h;
  const parts = { clock, store: () => h.store, newId: idMaker(clock), search: () => h.optional('indexer') };
  const rows = new PictureRows({
    ...parts,
    blobs: () => h.port('blobs'),
    judge: (text) => ({ text, hides: [] }),
  });
  h.extend('purger', (p) => {
    p.place(new DocFiles(parts).purgePlace());
    p.place(new PictureIndex({ ...parts, rows }).purgePlace());
  });
}
