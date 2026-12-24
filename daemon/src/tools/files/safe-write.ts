import { randomUUID } from 'node:crypto';
import { constants, lstatSync } from 'node:fs';
import { type FileHandle, mkdir, open, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { defineFaultPoints, faultAt } from '../../engine/fault.ts';
import { XinuError, diskError } from '../../errors.ts';
import { openReal, pathError } from '../paths/open.ts';
import { readWhole, sha256 } from './hash.ts';

const POINTS = ['file_before_temp', 'file_after_temp', 'file_before_rename', 'file_after_rename'] as const;
FAULT: defineFaultPoints('L07', POINTS);

/** The bytes that stand there now, or null when there is nothing. A write needs to know what it replaces. */
export async function present(real: string): Promise<{ data: Buffer; sha256: string; mode: number } | null> {
  const there = lstatSync(real, { throwIfNoEntry: false });
  if (there === undefined) return null;
  if (there.isSymbolicLink())
    throw new XinuError('invalid_argument', `${real} is a link; write to what it leads to`);
  const { data, mode, links } = await readWhole(real);
  // Its other name may stand anywhere, also in a folder that nobody opened.
  if (links > 1)
    throw new XinuError(
      'policy_blocked',
      `${real} has a second name somewhere else (a hard link), so it is not changed; write a new file instead`,
    );
  return { data, mode, sha256: sha256(data) };
}

/** A change is made to what the caller has read, and to nothing else (rule 10). */
export function requireUnchanged(
  now: { sha256: string } | null,
  expected: string | undefined,
  name: string,
): void {
  if (now === null) {
    if (expected !== undefined) throw new XinuError('conflict', `${name} is gone; nothing was changed`);
    return;
  }
  if (expected === undefined)
    throw new XinuError('conflict', `${name} exists; read it first and give its sha256 as expectedSha256`);
  if (expected !== now.sha256)
    throw new XinuError(
      'conflict',
      `${name} has changed since it was read; read it again. Nothing was changed`,
    );
}

/**
 * Puts these bytes in the place of the file (rule 11): the old file or the new one stands there, whenever the process
 * is killed. `real` comes from the path guard. `old`: what is there, by its digest, and null for nothing.
 */
export async function replaceFile(
  real: string,
  data: Uint8Array,
  o: { old: string | null; folders?: boolean },
): Promise<void> {
  const folder = dirname(real);
  if (o.folders === true)
    await mkdir(folder, { recursive: true, mode: 0o700 }).catch((e: unknown) => refuse(e, folder));
  const temporary = join(folder, `.${basename(real).slice(0, 60)}.${randomUUID()}.new`);
  FAULT: await faultAt('file_before_temp');
  try {
    const before = await present(real);
    const file = await openReal(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
    try {
      await file.writeFile(data);
      if (before !== null) await file.chmod(before.mode & 0o777);
      await file.sync();
    } finally {
      await file.close();
    }
    FAULT: await faultAt('file_after_temp');
    const now = await present(real);
    if ((now?.sha256 ?? null) !== o.old)
      throw new XinuError('conflict', `${real} has changed meanwhile; read it again. Nothing was changed`);
    FAULT: await faultAt('file_before_rename');
    await rename(temporary, real);
    FAULT: await faultAt('file_after_rename');
    await syncFolder(folder);
  } catch (e) {
    await rm(temporary, { force: true });
    throw e instanceof XinuError ? e : diskError(e);
  }
}

const refuse = (e: unknown, name: string): never => {
  throw pathError(e, name);
};

/** Without it a name could be lost with the power, though the bytes are there. */
export async function syncFolder(path: string): Promise<void> {
  let folder: FileHandle | null = null;
  try {
    folder = await open(path, 'r');
    await folder.sync();
  } catch {
    // Some volumes sync no folders. The file itself is on the disk.
  } finally {
    await folder?.close();
  }
}
