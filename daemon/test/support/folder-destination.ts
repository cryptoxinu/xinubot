import { createHash } from 'node:crypto';
import { type FileHandle, lstat, mkdir, open, readdir, rename, rm, stat, statfs } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { XinuError, diskError } from '../../src/errors.ts';
import { type Destination, type Stored, trouble } from '../../src/backup/destination.ts';
import { isStoredName, readSetName, requireStoredName } from '../../src/backup/set.ts';

const CHUNK = 256 * 1024;

/**
 * A folder that this process may read and write by itself. In the app Xinu Host does the same in Swift, by the same rules
 * (`FolderPlace.swift`).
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
    try {
      const folders = [''];
      if (meet('sets/', prefix))
        for (const name of await this.#names('sets/'))
          if (readSetName(name) !== null) folders.push(`sets/${name}/`);
      if (meet('blobs/', prefix)) folders.push('blobs/');
      const found = [];
      for (const folder of folders)
        for (const file of await this.#names(folder)) {
          const name = `${folder}${file}`;
          if (!name.startsWith(prefix) || !isStoredName(name)) continue;
          const facts = await lstat(join(this.#root, name));
          if (facts.isFile()) found.push({ name, size: facts.size });
        }
      return found.sort((a, b) => (a.name < b.name ? -1 : 1));
    } catch (e) {
      throw await this.#failure(e);
    }
  }
  /** The folders of all sets and of all blobs are not there before the first of them. Any other trouble throws. */
  async #names(folder: string): Promise<string[]> {
    try {
      return await readdir(join(this.#root, folder));
    } catch (e) {
      const isNew = ['sets/', 'blobs/'].includes(folder) && (e as NodeJS.ErrnoException).code === 'ENOENT';
      if (isNew && (await this.stat()).present) return [];
      throw e;
    }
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
      // A stop can remove the inbox while the source is still on the disk.
      const missing = e as NodeJS.ErrnoException;
      if (missing.code === 'ENOENT' && missing.path === path && (await this.stat()).present)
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
    if (!(await this.stat()).present) return trouble('destination_missing');
    const { path = this.#root, errno } = e as NodeJS.ErrnoException;
    return errno !== undefined && path.startsWith(this.#root) ? trouble('destination_unreadable') : known;
  }
}
const meet = (a: string, b: string): boolean => a.startsWith(b) || b.startsWith(a);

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
