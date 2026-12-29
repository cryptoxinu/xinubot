import { join } from 'node:path';
import { rulesEdits } from '../policy/rules-files.ts';
import { type Left, type SnapshotNote, leftBehind } from './snapshot.ts';
import { ALL, TAKEN_KINDS } from './taken.ts';

/** Of data that a newer build has changed. What cannot be read there counts as taken away. */
export function leftOrAll(root: string, database: string, note: SnapshotNote): Left {
  const known = leftBehind(root, database, note.at);
  if (known !== null) return known;
  return {
    ...{ epoch: note.epoch, accounts: null, added: {}, went: null, shown: [] },
    ...rulesEdits(null, null, join(root, 'home')),
    ...{ taken: { features: [ALL] }, unread: TAKEN_KINDS },
  };
}
