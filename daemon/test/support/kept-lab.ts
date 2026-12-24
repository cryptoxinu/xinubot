import { renameSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Logger } from '../../src/log.ts';
import type { Clock } from '../../src/ports.ts';
import type { BlobStore, Store } from '../../src/store/index.ts';
import { type KeeperParts, KeptFiles } from '../../src/tools/files/kept.ts';
import { swapFiles } from './swap-files.ts';

export const FOLDER = 'fld_01JZ0000000000000000000000';

/** The keeper with the real store and files, and one folder that is open for writing: the one a file lies in. */
export const keeperOf = (
  o: { store: () => Store; blobs: BlobStore; clock: Clock; log: Logger } & Partial<
    Pick<KeeperParts, 'publish' | 'maxBytes' | 'folders' | 'toTrash'>
  >,
): KeptFiles =>
  new KeptFiles({
    publish: (p) => Promise.try(() => swapFiles(p)),
    folders: { list: () => [], isAway: () => false },
    guard: { resolve: (real) => ({ real, zone: 'folder_write', folderId: FOLDER }) },
    toTrash: (real) => {
      renameSync(real, `${dirname(real)}/in the trash`);
      return Promise.resolve();
    },
    ...o,
    blobs: () => o.blobs,
  });
