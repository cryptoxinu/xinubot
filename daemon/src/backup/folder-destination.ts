import { createHash } from 'node:crypto';
import { type FileHandle, mkdir, open, readdir, rename, rm, stat, statfs } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { XinuError, diskError } from '../errors.ts';
import { type Destination, type Stored, trouble } from './destination.ts';
import { isStoredName, requireStoredName } from './set.ts';

const CHUNK = 256 * 1024;

/**
 * A folder that this process may read and write by itself: in tests and development builds. In a release Xinu Host does
 * the same in Swift, by the same rules.
 */
export class FolderDestination implements Destination {
  readonly #root: string;
  readonly #data: string;

  constructor(o: { root: string; dataDir: string }) {
    this.#root = o.root;
    this.#data = o.dataDir;
  }

  async stat(): Promise<{ present: boolean; freeBytes: number | null; sameVolumeAsData: boolean }> {
    const there = await stat(this.#root).catch(() => null);
    if (there?.isDirectory() !== true) return { present: false, freeBytes: null, sameVolumeAsData: false };
    const [{ bavail, bsize }, data] = await Promise.all([statfs(this.#root), stat(this.#data)]);
    return { present: true, freeBytes: bavail * bsize, sameVolumeAsData: there.dev === data.dev };
  }

  async list(prefix: string): Promise<{ name: string; size: number }[]> {
    await this.#present();
    const files = await readdir(this.#root, { recursive: true, withFileTypes: true });
    const names = files
      .filter((f) => f.isFile())
      .map((f) => join(f.parentPath, f.name).slice(this.#root.length + 1))
      .filter((name) => name.startsWith(prefix) && isStoredName(name))
      .sort();
    const found = [];
    for (const name of names) {
      const s = await stat(join(this.#root, name)).catch(() => null);
      if (s !== null) found.push({ name, size: s.size });
    }
    return found;
  }

  async remove(name: string): Promise<void> {
    const path = await this.#path(name);
    await rm(path, { force: true });
    if (!name.startsWith('sets/')) return;
    // The folder of a set goes with its last file.
    const folder = dirname(path);
    const left = await readdir(folder).catch(() => null);
    if (left?.length === 0) await rm(folder, { recursive: true, force: true });
  }

  async put(name: string, fromOutbox: string): Promise<Stored> {
    const path = await this.#path(name);
    // One name for each kind, so that what a crash leaves is written over and never piles up.
    const part = join(this.#root, `.part-${name.startsWith('blobs/') ? 'blob' : basename(name)}`);
    try {
      await rm(part, { force: true });
      const sent = await copy(fromOutbox, part);
      await mkdir(dirname(path), { recursive: true });
      await rename(part, path);
      await flush(dirname(path));
      const lies = await digestOf(path);
      if (lies.sha256 !== sent.sha256 || lies.size !== sent.size) throw trouble('not_as_written');
      return lies;
    } catch (e) {
      await rm(part, { force: true }).catch(() => undefined);
      throw await this.#failure(e);
    }
  }

  async get(name: string, toInbox: string): Promise<Stored> {
    const path = await this.#path(name);
    try {
      return await copy(path, toInbox);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT' && (await this.stat()).present)
        throw new XinuError('not_found', 'the backup has no such file');
      throw await this.#failure(e);
    }
  }

  async #path(name: string): Promise<string> {
    requireStoredName(name);
    await this.#present();
    return join(this.#root, name);
  }

  async #present(): Promise<void> {
    if (!(await this.stat()).present) throw trouble('destination_missing');
  }

  /** A volume that is pulled out fails in many ways, and a full one here is not the disk of the data. */
  async #failure(e: unknown): Promise<unknown> {
    const known = diskError(e);
    if (known instanceof XinuError && known.code === 'disk_low' && known.details === undefined)
      return trouble('destination_full');
    return (await this.stat()).present ? known : trouble('destination_missing');
  }
}

async function each(file: FileHandle, fn: (chunk: Uint8Array) => Promise<void> | void): Promise<Stored> {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(CHUNK);
  let size = 0;
  for (;;) {
    const { bytesRead } = await file.read(buffer, 0, CHUNK, size);
    if (bytesRead === 0) return { sha256: hash.digest('hex'), size };
    const chunk = buffer.subarray(0, bytesRead);
    hash.update(chunk);
    size += bytesRead;
    await fn(chunk);
  }
}

async function copy(from: string, to: string): Promise<Stored> {
  const source = await open(from, 'r');
  try {
    const target = await open(to, 'wx', 0o600);
    try {
      const told = await each(source, (chunk) => target.writeFile(chunk));
      await target.sync();
      return told;
    } finally {
      await target.close();
    }
  } finally {
    await source.close();
  }
}

async function digestOf(path: string): Promise<Stored> {
  const file = await open(path, 'r');
  try {
    return await each(file, () => undefined);
  } finally {
    await file.close();
  }
}

async function flush(folder: string): Promise<void> {
  const file = await open(folder, 'r');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}
