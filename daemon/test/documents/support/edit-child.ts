import { readFileSync } from 'node:fs';
import { systemClock } from '../../../src/clock.ts';
import { createLogger } from '../../../src/log.ts';
import { PatternRedactor } from '../../../src/redact/pattern-redactor.ts';
import { FileBlobStore } from '../../../src/store/blobs.ts';
import { dataDir } from '../../../src/store/datadir.ts';
import { type OpenedStore, openStore } from '../../../src/store/index.ts';
import { sha256 } from '../../../src/tools/files/hash.ts';
import type { EditAsk } from '../../../src/documents/editor.ts';
import { labOf } from './edit-lab.ts';

/** A daemon that sets one cell in a file of the owner and is killed at a point on the way. */
const [root = '', runId = '', threadId = '', file = ''] = process.argv.slice(2);
const redactor = new PatternRedactor();
const log = createLogger({ write: () => undefined, clock: systemClock, redactor });
const dir = dataDir(root);
const store: OpenedStore = openStore({ dir, clock: systemClock, redactor, log });
const blobs = new FileBlobStore({ dir: dir.blobs, store: () => store, clock: systemClock });
const ask: EditAsk = {
  ...{ op: 'cells', path: file, baseTag: sha256(readFileSync(file)), isCopy: false },
  changes: [{ op: 'set', sheet: 'Data', cells: [{ ref: 'B2', value: { n: '5' } }] }],
};
await labOf({ ...{ root, file, blobs, log }, store: () => store, clock: systemClock }).edit(ask, {
  ...{ runId, threadId },
});
store.close();
