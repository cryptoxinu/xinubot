import { renameSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Logger } from '../../src/log.ts';
import type { Clock } from '../../src/ports.ts';
import type { BlobStore, Store } from '../../src/store/index.ts';
import { KeptFiles } from '../../src/tools/files/kept.ts';

export const FOLDER = 'fld_01JZ0000000000000000000000';

/** The keeper with the real store and files, and one folder that is open for writing: the one a file lies in. */
export const keeperOf = (o: { store: () => Store; blobs: BlobStore; clock: Clock; log: Logger }): KeptFiles =>
  new KeptFiles({
    ...o,
    blobs: () => o.blobs,
    folders: { list: () => [] },
    guard: { resolve: (real) => ({ real, zone: 'folder_write', folderId: FOLDER }) },
    toTrash: (real) => {
      renameSync(real, `${dirname(real)}/in the trash`);
      return Promise.resolve();
    },
  });
