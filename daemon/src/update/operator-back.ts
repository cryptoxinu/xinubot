import type { Helper } from '../helper/client.ts';
import { readRecord } from '../installation/record.ts';
import { RestoreFiles } from '../restore/journal.ts';
import { dataDir } from '../store/datadir.ts';
import { UpdateFiles } from './journal.ts';
import { leftOrAll } from './left.ts';
import { bringSnapshotOf, isReadable, snapshotNote } from './snapshot.ts';

/**
 * Before `turnBack`: whoever runs this computer has put the build before in its place again (R-254). Its person agreed to
 * the newer build with the copy that was made then, so this is the same way back, and it ends paused as well. When the
 * newer build has not changed the schema the data stays as it is.
 *
 * It happens once. What the operator did stays on record for good, but the end of a way back drops the copy, and one that
 * was made after it belongs to the next build.
 */
export async function takeOperatorBack(
  helper: Helper,
  root: string,
  o: { version: string; now: number },
): Promise<void> {
  const { version, now } = o;
  const back = (await readRecord(helper))?.back;
  if (back === undefined) return;
  const files = new UpdateFiles(root);
  if (files.back() !== null || new RestoreFiles(root).journal() !== null) return;
  if (!bringSnapshotOf(root, version)) return;
  const note = snapshotNote(root);
  if (note === null || note.at > back.at) return;
  const { database } = dataDir(root);
  const { epoch, ...left } = leftOrAll(root, database, note);
  files.writeBack({
    ...{ v: 1, step: 'agreed', startedAt: now, swaps: false },
    ...{ from: back.from, to: version, minEpoch: epoch + 1 },
    ...(isReadable(database) === false ? { dataFrom: note.at, ...left } : {}),
  });
}
