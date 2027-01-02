import { systemClock } from '../../src/clock.ts';
import { createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { FileBlobStore } from '../../src/store/blobs.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { type OpenedStore, openStore } from '../../src/store/index.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import { KeptFiles } from '../../src/tools/files/kept.ts';
import { acrossVolumes, moveTo } from '../../src/tools/files/move.ts';
import { present } from '../../src/tools/files/safe-write.ts';
import { treeDigest } from '../../src/tools/files/tree.ts';
import { FOLDER, keeperOf, keptIn, toTrash } from './kept-lab.ts';

/**
 * A daemon that changes, moves or puts away one file of the owner and is killed at a point on the way, or as it puts the
 * file back.
 */
const [root = '', runId = '', path = '', what = '', cardId = ''] = process.argv.slice(2);
const redactor = new PatternRedactor();
const log = createLogger({ write: () => undefined, clock: systemClock, redactor });
const dir = dataDir(root);
const store: OpenedStore = openStore({ dir, clock: systemClock, redactor, log });
const blobs = new FileBlobStore({ dir: dir.blobs, store: () => store, clock: systemClock });
const kept: KeptFiles = keeperOf({
  store: () => store,
  blobs,
  clock: systemClock,
  log,
  folder: keptIn(root),
});
if (what === 'undo') {
  store.tx((t) => kept.undo(t, cardId, true));
  await kept.resume();
} else if (what === 'move' || what === 'across' || what === 'trash') {
  const movedTo = `${path}.moved`;
  await kept.place(
    {
      ...{
        kind: what === 'trash' ? what : 'move',
        runId,
        folderId: FOLDER,
        path,
        tree: await treeDigest(path),
        bytes: 3,
      },
      ...(what === 'trash' ? {} : { movedTo }),
    },
    (beside) =>
      what === 'trash'
        ? toTrash(path)
        : (what === 'move' ? moveTo : acrossVolumes)(path, movedTo, undefined, undefined, beside),
  );
} else {
  const now = await present(path);
  const old = now === null ? null : { data: now.data, sha256: sha256(now.data) };
  await kept.replace({ runId, folderId: FOLDER, path, old, next: Buffer.from('new') });
}
store.close();
