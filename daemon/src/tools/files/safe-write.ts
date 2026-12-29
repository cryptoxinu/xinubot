import { fromHost, placeOf, type FileHost } from './host-folder.ts';
import type { Resolved } from '../paths/guard.ts';
import { randomUUID } from 'node:crypto';
import { constants, lstatSync, renameSync } from 'node:fs';
import { type FileHandle, mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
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
  o: { old: string | null; folders?: boolean; carry?: OwnWrite['carry'] },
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
    if (before !== null) await o.carry?.(real, temporary);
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

/** A file that takes the name `path`, from the same folder. `replaces`: the two change places in one step. */
export interface Publication {
  path: string;
  temporary: string;
  replaces: boolean;
}
/** Xinu Host does it. A volume that has no such step answers `unsupported`. */
export type Publish = (p: Publication) => Promise<void>;
export const temporaryFor = (real: string): string =>
  join(dirname(real), `.${basename(real).slice(0, 60)}.${randomUUID()}.new`);

/** Where it is written, until all of it is there. */
const partOf = (temporary: string): string => `${temporary}.part`;

export interface OwnWrite {
  /** What the caller has seen there, by its digest, and null for nothing. */
  old: string | null;
  /** From `temporaryFor`. */
  temporary: string;
  publish: Publish;
  /** The file stands in its place now; `false` when it was taken back out. */
  isOut: (now: boolean) => void;
  /**
   * Waits before what was displaced is let go of. A program that had the file open writes on in the old one, and that is
   * then found and put back (L45 rule 20).
   */
  pause?: () => Promise<void>;
  /** Throws when it is over by now. It is asked right before the step, and then nothing has changed. */
  mayGo?: () => void;
  /** What the old file bears beside its bytes goes to the new one before that stands in its place. */
  carry?: (from: string, to: string) => Promise<void>;
}

/**
 * The same for a file of the owner, who may save at any moment (rule 7). The two files change places, so what was
 * displaced can be looked at. A save that came in between goes back into its place, and the answer is `conflict`.
 */
export async function replaceOwn(real: string, data: Uint8Array, o: OwnWrite): Promise<void> {
  const { temporary, old } = o;
  const ours = sha256(data);
  const changed = (savedAs?: string): XinuError =>
    new XinuError(
      'conflict',
      `${real} has changed meanwhile; read it again. Nothing was changed`,
      savedAs === undefined ? undefined : { savedAs },
    );
  await mkdir(dirname(real), { recursive: true, mode: 0o700 }).catch((e: unknown) =>
    refuse(e, dirname(real)),
  );
  FAULT: await faultAt('file_before_temp');
  try {
    const before = await present(real);
    const part = partOf(temporary);
    const file = await openReal(part, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
    try {
      await file.writeFile(data);
      if (before !== null) await file.chmod(before.mode & 0o777);
      await file.sync();
    } finally {
      await file.close();
    }
    if (before !== null) await o.carry?.(real, part);
    // Under the name of the temporary file there is never half of one, so what is there is ours or was displaced.
    await rename(part, temporary);
    FAULT: await faultAt('file_after_temp');
    if (((await present(real))?.sha256 ?? null) !== old) throw changed();
    FAULT: await faultAt('file_before_rename');
    o.mayGo?.();
    await exchange(real, ours, o);
  } catch (e) {
    await rm(partOf(temporary), { force: true });
    // What it was exchanged for may be a save of the owner. Only our own bytes go here; `settle` sees to the rest.
    if ((await digestOf(temporary).catch(() => null)) === ours) await rm(temporary, { force: true });
    throw e instanceof XinuError ? e : diskError(e);
  }
  o.isOut(true);
  const { kept } = await afterwards(real, async () => {
    FAULT: await faultAt('file_after_rename');
    if (o.pause !== undefined && old !== null && (await digestOf(temporary)) === old) await o.pause();
    return settle(real, { ...o, ours });
  });
  if (kept !== 'nothing') {
    if (kept !== 'in its place' && (await digestOf(real).catch(() => null)) === ours)
      throw new XinuError(
        'outcome_unknown',
        `${real} was written. The owner saved it at that moment, and that save is now ${kept}. Read both`,
        { savedAs: kept },
      );
    o.isOut(false);
    throw kept === 'in its place' ? changed() : changed(kept);
  }
  await syncFolder(dirname(real));
}

/** What fails once the file has changed says so, for else the caller would hear that nothing was done. */
const afterwards = <T>(real: string, work: () => Promise<T>): Promise<T> =>
  work().catch((e: unknown) => {
    const why = e instanceof Error ? e.message : String(e);
    throw new XinuError(
      'outcome_unknown',
      `${real} was written, and then something failed: ${why}. Read it again`,
    );
  });

/** Throws when the new file is not in its place, whatever the answer was: a late one may have been carried out. */
async function exchange(real: string, ours: string, o: OwnWrite): Promise<void> {
  const { temporary, old, publish } = o;
  try {
    await publish({ path: real, temporary, replaces: old !== null });
  } catch (e) {
    if (e instanceof XinuError && e.code === 'unsupported') return renameOver(real, o);
    if ((await digestOf(temporary)) !== ours) return;
    throw e instanceof XinuError && e.code !== 'outcome_unknown'
      ? e
      : new XinuError('tool_failed', 'Xinu Host did not answer. Nothing was changed');
  }
}

/** For a volume that cannot exchange. The look and the step follow each other with nothing in between. */
async function renameOver(real: string, { temporary, old }: OwnWrite): Promise<void> {
  const conflict = (): XinuError =>
    new XinuError('conflict', `${real} has changed meanwhile; read it again. Nothing was changed`);
  if (old === null) {
    if (lstatSync(real, { throwIfNoEntry: false }) !== undefined) throw conflict();
    renameSync(temporary, real);
    return;
  }
  const file = await openReal(real, constants.O_RDONLY);
  try {
    const read = async (): Promise<Buffer> => {
      const all = Buffer.alloc((await file.stat()).size);
      await file.read(all, 0, all.length, 0);
      return all;
    };
    const seen = await file.stat({ bigint: true });
    if (sha256(await read()) !== old) throw conflict();
    const now = lstatSync(real, { bigint: true });
    if (now.ino !== seen.ino || now.mtimeNs !== seen.mtimeNs || now.size !== seen.size) throw conflict();
    renameSync(temporary, real);
    const isBack = await afterwards(real, async () => {
      // A program that had it open can have written to what is gone now. That goes back.
      const later = await read();
      if (sha256(later) === old) return false;
      await writeFile(temporary, later, { flag: 'wx', mode: Number(seen.mode) & 0o777 });
      renameSync(temporary, real);
      return true;
    });
    if (isBack) throw conflict();
  } finally {
    await file.close();
  }
}

/** The digest of a plain file, and null for nothing. */
const digestOf = async (real: string): Promise<string | null> =>
  lstatSync(real, { throwIfNoEntry: false }) === undefined ? null : sha256((await readWhole(real)).data);

/**
 * What became of the file beside it, also after a stop at any step. It holds our bytes, or those that it replaced: then
 * it goes. Or the owner saved at that moment: then that save goes back into
 * its place, and where a newer one stands there already, or Xinu Host does not do it, it gets a name of its own, for
 * nobody finds a hidden file. `kept`: where the save is now.
 */
export async function settle(
  real: string,
  {
    temporary,
    ours,
    old,
    publish,
  }: { temporary: string; ours: string; old: string | null; publish: Publish },
): Promise<{ kept: 'nothing' | 'in its place' | (string & {}) }> {
  const drop = (): Promise<void> => rm(temporary, { force: true });
  await rm(partOf(temporary), { force: true });
  const [beside, live] = [await digestOf(temporary), await digestOf(real)];
  if (beside === null) return { kept: 'nothing' };
  if (beside === ours || beside === old) {
    await drop();
    return { kept: 'nothing' };
  }
  if (live === ours) {
    // What became of it, the files say.
    await publish({ path: real, temporary, replaces: true }).catch(() => undefined);
    if ((await digestOf(temporary)) === ours) {
      await drop();
      return { kept: 'in its place' };
    }
  }
  const name = nameBeside(real, 'saved');
  renameSync(temporary, name);
  return { kept: name };
}

/** `plan (saved 2).md`: a name that nothing has. */
export function nameBeside(real: string, word: 'saved' | 'new'): string {
  const kind = extname(real);
  const stem = join(dirname(real), basename(real, kind));
  for (let n = 1; ; n += 1) {
    const name = `${stem} (${word}${n === 1 ? '' : ` ${n}`})${kind}`;
    if (lstatSync(name, { throwIfNoEntry: false }) === undefined) return name;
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

/** A missing Host file can be created. A missing grant or an unreachable Host cannot be treated as a new file. */
export async function presentAt(at: Resolved, host: FileHost | undefined) {
  if (!at.hostChoice) return present(at.real);
  if (!host) throw new XinuError('permission_missing', 'Xinu Host is needed for this file.');
  try {
    return await fromHost(host, placeOf(at));
  } catch (e) {
    if (e instanceof XinuError && e.code === 'not_found') return null;
    throw e;
  }
}
