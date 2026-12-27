import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { Decrypter } from 'age-encryption';
import { reading } from '../backup/seal.ts';
import { systemClock } from '../clock.ts';
import { XinuError, diskError } from '../errors.ts';
import { readOpeningKey } from './key.ts';
import { FORMAT, type Part, partsIn } from './tar.ts';

export interface Opened {
  files: number;
  space: string;
  at: number;
}
const INVENTORY = 'inventory.json';
const MOST_INVENTORY = 64 * 1024 * 1024;
/** What is not opened yet, with the process that opens it. */
const COMING = /^\.xinu-opening-(\d+)-[0-9a-f]{12}$/;

const refused = (why: string, reason: string): XinuError => new XinuError('tool_failed', why, { reason });
const damaged = (): XinuError =>
  refused('This file was changed or cut short, or it is no export.', 'export_damaged');

/**
 * Opens an export into a folder that is new or empty. It needs no daemon and no data folder. Everything is written beside
 * that folder and gets its name only when the inventory at the end agrees, so whatever goes wrong leaves nothing (E13).
 * What a killed process had to leave there is deleted by the next one.
 */
export async function openExport(o: {
  file: string;
  /** As it was typed. */
  key: string;
  folder: string;
  /** Marks the files as downloaded, so that macOS asks before it opens a program among them. */
  mark?: (folder: string) => Promise<void>;
  /** Ends it, and nothing is left. */
  signal?: AbortSignal;
}): Promise<Opened> {
  const { kind, identity } = readOpeningKey(o.key);
  const folder = resolve(o.folder);
  const isThere = existsSync(folder);
  if (isThere && (!statSync(folder).isDirectory() || readdirSync(folder).length > 0))
    throw new XinuError('invalid_argument', 'The folder is not empty.', { field: 'folder' });
  const beside = dirname(folder);
  removeLeft(beside);
  const coming = join(beside, `.xinu-opening-${process.pid}-${randomBytes(6).toString('hex')}`);
  const file = await open(o.file, 'r').catch((e: unknown) => {
    throw (e as NodeJS.ErrnoException).code === 'ENOENT'
      ? new XinuError('not_found', 'There is no such file.')
      : diskError(e);
  });
  try {
    await mkdir(coming, { mode: 0o700 });
    const age = new Decrypter();
    age.addIdentity(identity);
    const plain = await age.decrypt(reading(file)).catch((e: unknown) => {
      // The library says so only in its words. `export.key` fails when they change.
      if (!/no identity matched/.test(String(e))) throw e;
      throw kind === 'export'
        ? refused('This key belongs to another export.', 'other_export')
        : refused('This export was made with an earlier recovery key.', 'earlier_recovery_key');
    });
    const told = await unpack(plain, coming, o.signal);
    await (o.mark ?? markDownloaded)(coming);
    o.signal?.throwIfAborted();
    // An empty folder gives way to it in one step.
    renameSync(coming, folder);
    return told;
  } catch (e) {
    if (o.signal?.aborted === true) throw refused('It was stopped, and nothing is left of it.', 'stopped');
    throw unopened(e);
  } finally {
    rmSync(coming, { recursive: true, force: true });
    await file.close();
  }
}

/** Of processes that no longer run, and of no other. */
function removeLeft(folder: string): void {
  const names = existsSync(folder) ? readdirSync(folder) : [];
  for (const name of names) {
    const pid = COMING.exec(name)?.[1];
    if (pid !== undefined && !isRunning(Number(pid)))
      rmSync(join(folder, name), { recursive: true, force: true });
  }
}
function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

function unopened(e: unknown): unknown {
  const known = diskError(e);
  if (known instanceof XinuError)
    return known.code === 'disk_low'
      ? new XinuError('disk_low', 'There is not enough room on this disk.')
      : known;
  const code = (e as { code?: unknown } | null)?.code;
  // A trouble of the disk or of the folder, and not of the file.
  if (typeof code === 'string' && /^E[A-Z]+$/.test(code))
    return new XinuError('tool_failed', `The folder cannot be written (${code}).`);
  return damaged();
}

async function unpack(
  from: AsyncIterable<Uint8Array>,
  folder: string,
  signal: AbortSignal | undefined,
): Promise<Opened> {
  const written = new Map<string, { size: number; sha256: string }>();
  let last: Buffer | null = null;
  for await (const part of partsIn(from)) {
    // Nothing stands behind the inventory.
    if (last !== null) throw damaged();
    if (part.path === INVENTORY) last = await inMemory(part);
    else written.set(part.path, await write(part, folder, signal));
  }
  const inventory = last === null ? null : inventoryIn(last);
  if (last === null || inventory === null) throw damaged();
  if (inventory.files.length !== written.size) throw damaged();
  for (const { path, size, sha256 } of inventory.files) {
    const is = written.get(path);
    if (is?.size !== size || is.sha256 !== sha256) throw damaged();
  }
  await write({ path: INVENTORY, size: last.length, data: [last] }, folder);
  return { files: written.size + 1, space: inventory.space, at: inventory.at };
}

async function inMemory(part: Part): Promise<Buffer> {
  if (part.size > MOST_INVENTORY) throw damaged();
  const parts: Uint8Array[] = [];
  for await (const chunk of part.data) parts.push(Uint8Array.from(chunk));
  return Buffer.concat(parts);
}

async function write(
  part: Part,
  folder: string,
  signal?: AbortSignal,
): Promise<{ size: number; sha256: string }> {
  const to = join(folder, part.path);
  await mkdir(dirname(to), { recursive: true, mode: 0o700 });
  const file = await open(to, 'wx', 0o600);
  const hash = createHash('sha256');
  try {
    for await (const chunk of part.data) {
      signal?.throwIfAborted();
      hash.update(chunk);
      await file.writeFile(chunk);
    }
    await file.sync();
  } finally {
    await file.close();
  }
  return { size: part.size, sha256: hash.digest('hex') };
}

interface Inventory {
  space: string;
  at: number;
  files: { path: string; size: number; sha256: string }[];
}
function inventoryIn(bytes: Buffer): Inventory | null {
  let v: Partial<Inventory> & { version?: unknown };
  try {
    v = JSON.parse(bytes.toString('utf8')) as typeof v;
  } catch {
    return null;
  }
  if (typeof v.version === 'number' && v.version > FORMAT)
    throw refused('A newer version of Xinu Bot made this export.', 'export_newer');
  if (v.version !== FORMAT || typeof v.space !== 'string' || typeof v.at !== 'number') return null;
  return Array.isArray(v.files) ? (v as Inventory) : null;
}

/** `0083`: loaded by a program that the owner used, and not opened yet. */
async function markDownloaded(folder: string): Promise<void> {
  if (process.platform !== 'darwin') return;
  const since = Math.floor(systemClock.now() / 1000).toString(16);
  const value = `0083;${since};Xinu Bot;`;
  await promisify(execFile)('/usr/bin/xattr', ['-r', '-w', 'com.apple.quarantine', value, folder]);
}
