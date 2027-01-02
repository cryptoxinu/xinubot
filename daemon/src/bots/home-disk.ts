import { defineFaultPoints, fault } from '../engine/fault.ts';
import { NoPlainFile, type WorkFiles } from './work-files.ts';

// Named where it is used: a restore makes `home/` in a thread that loads none of the other files with points.
FAULT: defineFaultPoints('home-disk', ['home_file']);

/**
 * Makes the changes of a commit in the working files. A file that holds neither the old nor the new version was edited
 * from outside: it stays, and the comparison finds it.
 */
export function showOnDisk(
  work: WorkFiles,
  changes: ReadonlyMap<string, { before: string | null; after: string | null }>,
  body: (oid: string) => Buffer,
): void {
  for (const [path, { before, after }] of changes) {
    FAULT: fault('home_file');
    try {
      const now = work.oidAt(path);
      if (now === after) continue;
      const cutOff = now === null && before !== null && work.wasCutOff(path, before, after);
      work.replace(path, cutOff ? null : before, after === null ? null : body(after));
    } catch (e) {
      if (!(e instanceof NoPlainFile)) throw e;
    }
  }
}
