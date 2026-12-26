import { readFileSync, writeFileSync } from 'node:fs';
import { systemClock } from '../../../src/clock.ts';
import { watchFaults } from '../../../src/engine/fault.ts';
import { createLogger } from '../../../src/log.ts';
import { PatternRedactor } from '../../../src/redact/pattern-redactor.ts';
import { FileBlobStore } from '../../../src/store/blobs.ts';
import { dataDir } from '../../../src/store/datadir.ts';
import { type OpenedStore, openStore } from '../../../src/store/index.ts';
import { sha256 } from '../../../src/tools/files/hash.ts';
import type { EditAsk } from '../../../src/documents/editor.ts';
import { labOf } from './edit-lab.ts';

/**
 * A daemon that sets one cell in a file of the owner and is killed at a point on the way. `undone`: it takes the edit
 * back too. `crossed`: another program saves the file while the edit is on its way.
 */
const [root = '', runId = '', threadId = '', file = '', way = ''] = process.argv.slice(2);
const redactor = new PatternRedactor();
const log = createLogger({ write: () => undefined, clock: systemClock, redactor });
const dir = dataDir(root);
const store: OpenedStore = openStore({ dir, clock: systemClock, redactor, log });
const blobs = new FileBlobStore({ dir: dir.blobs, store: () => store, clock: systemClock });
const ask: EditAsk = {
  ...{ op: 'cells', path: file, baseTag: sha256(readFileSync(file)), isCopy: false },
  changes: [{ op: 'set', sheet: 'Data', cells: [{ ref: 'B2', value: { n: '5' } }] }],
};
if (way === 'crossed')
  watchFaults((point) => {
    if (point === 'doc_after_row') writeFileSync(file, 'saved by another program');
  });
const lab = labOf({ ...{ root, file, blobs, log }, store: () => store, clock: systemClock });
const { answer } = await lab.edit(ask, { runId, threadId });
if (way === 'undone') await lab.edit({ op: 'undo', editId: answer['editId'] as string }, { runId, threadId });
store.close();
