import { constants, existsSync, lstatSync, readdirSync, renameSync } from 'node:fs';
import { chmod, lstat, mkdir, open, opendir, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Json } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../errors.ts';
import type { Definition } from './config.ts';

export const COPY_LIMITS = { files: 2000, fileBytes: 10_000_000, allBytes: 50_000_000 };
const MAX_DEPTH = 32;
/** Files, and the folders that they can lie in. */
const MOST_LOOKED_AT = COPY_LIMITS.files * 3;
/** What stands beside the copies of a server, and beside those of a plug-in. */
const MARKS = { server: '.server', plugIn: '.plug-in' } as const;
export type Mark = keyof typeof MARKS;
const OTHER = { server: 'plugIn', plugIn: 'server' } as const;
/** What is being deleted has such a name, which is no id, so whoever takes the id next loses nothing by it. */
const GONE = '.gone-';
/** Whether these copies are of a plug-in, which has its own source of skills. */
export const isPlugIn = (folder: string, id: string): boolean => existsSync(join(folder, id, MARKS.plugIn));
const CHUNK = 1 << 16;
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DIGEST = /^[0-9a-f]{64}$/;

const wrong = (why: string, path?: string): never => {
  throw new XinuError('invalid_argument', why, path === undefined ? undefined : { path });
};

interface Found {
  /** With `/`, from the top of the folder. */
  path: string;
  isFolder: boolean;
  runs: boolean;
}
/** One file of a copy. */
export interface PinnedFile {
  path: string;
  sha256: string;
  bytes: number;
  /** It is marked as a program. */
  runs: boolean;
}

/** The only writer of `extensions/`. What stands in there is what the owner approved, byte by byte. */
export class PinnedCopies {
  readonly #folder: string;
  readonly #room: () => void;

  /** `folder`: `extensions` in the data folder. `room` throws when nothing may be written now. */
  constructor(o: { folder: string; room?: () => void }) {
    this.#folder = o.folder;
    this.#room = o.room ?? (() => undefined);
  }

  pathOf(id: string, digest: string): string {
    if (!ID.test(id) || !DIGEST.test(digest)) return wrong('this names no copy');
    return join(this.#folder, id, digest);
  }

  /**
   * Copies a real folder. Whatever is refused leaves nothing here, and nothing of it has run. `d` is null for a plug-in,
   * of which nothing is to be run. `leaves`: a path that is not looked at and not copied.
   */
  async copy(
    from: string,
    id: string,
    d: Definition | null,
    leaves: (path: string) => boolean = () => false,
  ): Promise<{ digest: string; files: number }> {
    if (!ID.test(id)) return wrong('this names no copy');
    this.#room();
    const found = await listed(from, leaves);
    const home = join(this.#folder, id);
    const half = join(home, `.new-${randomUUID()}`);
    await mkdir(half, { recursive: true, mode: 0o700 });
    try {
      const sums: [string, string][] = [];
      let bytes = 0;
      for (const f of found) {
        const to = join(half, f.path);
        if (f.isFolder) {
          await mkdir(to, { mode: 0o700 });
          continue;
        }
        const one = await copyFile(join(from, f.path), to, f.path);
        bytes += one.bytes;
        if (bytes > COPY_LIMITS.allBytes) wrong('the folder is larger than 50 MB');
        await chmod(to, f.runs ? 0o500 : 0o400);
        sums.push([f.path, one.sha256]);
      }
      if (sums.length === 0) wrong('the folder is empty');
      const digest = digestOf(sums, d);
      const at = this.pathOf(id, digest);
      // One that is there as it should be may be in use at this moment.
      if (await this.check(id, digest, d)) await rm(half, { recursive: true, force: true });
      else {
        await rm(at, { recursive: true, force: true });
        await rename(half, at);
      }
      return { digest, files: sums.length };
    } catch (e) {
      await rm(half, { recursive: true, force: true });
      // Only when no other copy of this server is in it.
      await rmdir(home).catch(() => undefined);
      if (e instanceof XinuError) throw e;
      throw new XinuError('tool_failed', 'the folder could not be copied');
    }
  }

  /** Whether the copy is still, byte by byte, what this digest says. */
  async check(id: string, digest: string, d: Definition | null): Promise<boolean> {
    return (await this.files(id, digest, d)) !== null;
  }
  /** The files of a copy, or null when it is not, byte by byte, what this digest says. */
  async files(id: string, digest: string, d: Definition | null): Promise<PinnedFile[] | null> {
    try {
      const at = this.pathOf(id, digest);
      const files: PinnedFile[] = [];
      for (const { path, isFolder, runs } of await listed(at))
        if (!isFolder) files.push({ path, runs, ...(await sumOf(join(at, path))) });
      return digestOf(
        files.map((f) => [f.path, f.sha256]),
        d,
      ) === digest
        ? files
        : null;
    } catch {
      return null;
    }
  }

  /** Whether this place is marked as one of the other kind. */
  isOfOther(id: string, mark: Mark): boolean {
    return existsSync(join(this.#folder, id, MARKS[OTHER[mark]]));
  }
  /** Marks the place of a server or a plug-in, so that what a crash leaves of it is known from what others keep here. */
  async claim(id: string, mark: Mark = 'server'): Promise<void> {
    if (!ID.test(id)) return wrong('this names no copy');
    this.#room();
    if (this.isOfOther(id, mark))
      throw new XinuError('conflict', 'this name was given away meanwhile. Try again');
    await mkdir(join(this.#folder, id), { recursive: true, mode: 0o700 });
    await writeFile(join(this.#folder, id, MARKS[mark]), '', { mode: 0o600 });
  }
  /** The ids of all servers, or plug-ins, that have a place here. */
  async claimed(mark: Mark = 'server'): Promise<string[]> {
    const names = await readdir(this.#folder).catch(() => []);
    // What a crash has left of a removal.
    for (const name of names)
      if (name.startsWith(GONE)) await rm(join(this.#folder, name), { recursive: true, force: true });
    return names.filter((id) => ID.test(id) && existsSync(join(this.#folder, id, MARKS[mark])));
  }

  /**
   * What the disk says of a copy without reading it: another text as soon as anything in it was written, put there or
   * taken away. Null when it is not there.
   */
  stateOf(id: string, digest: string): string | null {
    const root = this.pathOf(id, digest);
    const lines: string[] = [];
    const left = [''];
    try {
      for (let at = left.pop(); at !== undefined; at = left.pop()) {
        const s = lstatSync(join(root, at), { bigint: true });
        lines.push([at, s.ino, s.mode, s.size, s.mtimeNs, s.ctimeNs].join(' '));
        // One that has grown beyond what a copy can hold is another one already.
        if (lines.length > MOST_LOOKED_AT) break;
        if (s.isDirectory()) for (const name of readdirSync(join(root, at)).sort()) left.push(join(at, name));
      }
    } catch {
      return null; // it is not there, or goes away at this moment
    }
    return lines.join('\n');
  }

  /** Deletes the copies of a server or a plug-in, all but `keep`. What the other kind has marked stays as it is. */
  async remove(id: string, mark: Mark, ...keep: string[]): Promise<void> {
    if (!ID.test(id)) return;
    const home = join(this.#folder, id);
    if (this.isOfOther(id, mark)) return;
    if (keep.length === 0) {
      if (!existsSync(home)) return;
      const gone = join(this.#folder, `${GONE}${randomUUID()}`);
      renameSync(home, gone);
      return rm(gone, { recursive: true, force: true });
    }
    const stays = new Set<string>([...keep, ...Object.values(MARKS)]);
    const all = await opendir(home).catch(() => null);
    if (all === null) return;
    for await (const e of all)
      if (!stays.has(e.name)) await rm(join(home, e.name), { recursive: true, force: true });
  }
}

/** Over the sorted pairs of path and content, and what is to be done with them. */
const digestOf = (sums: readonly [string, string][], d: Definition | null): string =>
  sha256Hex(
    canonicalJson({
      files: [...sums].sort(([a], [b]) => (a < b ? -1 : 1)),
      definition: d as unknown as Json,
    }),
  );

/** Everything below a folder, folders before what is in them. Throws for whatever a copy could not hold as it is. */
async function listed(root: string, leaves: (path: string) => boolean = () => false): Promise<Found[]> {
  const top = await lstat(root).catch(() => wrong('there is no such folder'));
  if (!top.isDirectory()) wrong('this is no folder');
  const found: Found[] = [];
  let files = 0;
  let bytes = 0;
  const left: { path: string; depth: number }[] = [{ path: '', depth: 0 }];
  for (let at = left.pop(); at !== undefined; at = left.pop()) {
    if (at.depth > MAX_DEPTH) wrong('the folders are too deep', at.path);
    const names = new Set<string>();
    for await (const e of await opendir(join(root, at.path))) {
      const path = at.path === '' ? e.name : `${at.path}/${e.name}`;
      if (leaves(path)) continue;
      if (e.name.includes('\\') || /\p{Cc}/u.test(e.name)) wrong('a file has an odd name', path);
      // The disk of a Mac takes two such names for one file, so one of the two would stand for the other.
      const same = e.name.normalize('NFC').toLowerCase().normalize('NFC');
      if (names.has(same)) wrong('two names in it are the same but for capitals or accents', path);
      names.add(same);
      if (e.isSymbolicLink()) wrong('it holds a link', path);
      if (!e.isDirectory() && !e.isFile()) wrong('it holds something that is no file', path);
      const { mode, nlink, size } = await lstat(join(root, path));
      if (e.isDirectory()) left.push({ path, depth: at.depth + 1 });
      else {
        if (nlink > 1) wrong('it holds a link', path);
        if (size > COPY_LIMITS.fileBytes) wrong('a file is larger than 10 MB', path);
        if ((files += 1) > COPY_LIMITS.files) wrong('it holds more than 2,000 files');
        if ((bytes += size) > COPY_LIMITS.allBytes) wrong('the folder is larger than 50 MB');
      }
      found.push({ path, isFolder: e.isDirectory(), runs: (mode & 0o100) !== 0 });
    }
  }
  return found.sort((a, b) => (a.path < b.path ? -1 : 1));
}

async function sumOf(path: string, to?: (part: Buffer) => Promise<unknown>) {
  // The file could have become a link since it was listed.
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) wrong('it holds something that is no file', path);
    const sum = createHash('sha256');
    let bytes = 0;
    const buffer = Buffer.alloc(CHUNK);
    for (;;) {
      const { bytesRead } = await file.read(buffer, 0, CHUNK);
      if (bytesRead === 0) return { sha256: sum.digest('hex'), bytes };
      const part = buffer.subarray(0, bytesRead);
      bytes += bytesRead;
      if (bytes > COPY_LIMITS.fileBytes) wrong('a file is larger than 10 MB', path);
      sum.update(part);
      await to?.(part);
    }
  } finally {
    await file.close();
  }
}
async function copyFile(from: string, to: string, path: string) {
  const out = await open(to, 'wx', 0o600);
  try {
    return await sumOf(from, (part) => out.writeFile(part));
  } catch (e) {
    if (e instanceof XinuError) throw e;
    return wrong('a file could not be read', path);
  } finally {
    await out.close();
  }
}
