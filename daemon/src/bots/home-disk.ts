import { fault } from '../engine/fault.ts';
import { NoPlainFile, type WorkFiles } from './work-files.ts';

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
      if (now === after || now !== before) continue;
      if (after === null) work.remove(path);
      else work.write(path, body(after));
    } catch (e) {
      if (!(e instanceof NoPlainFile)) throw e;
    }
  }
}
