import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type Packed, bytesOf, entriesOf } from '../../bots/import/archive.ts';
import { Unread } from '../../bots/import/types.ts';
import { foldedName } from '../../bots/home-paths.ts';
import { XinuError } from '../../errors.ts';
import { COPY_LIMITS } from '../pinned-copy.ts';

const MAX_DEPTH = 32;
/** What the disk of a Mac takes for one name, and for a whole path with the folder that it goes into. */
const [MAX_NAME, MAX_PATH] = [255, 700];
/** Entries for folders count too. */
export const MAX_ENTRIES = COPY_LIMITS.files * 2;

const refuse = (why: string, path?: string): never => {
  throw new XinuError('invalid_argument', why, path === undefined ? undefined : { path: path.slice(0, 200) });
};

/** Leavings of the Finder and the store of git. Nobody could judge them, and no plug-in needs them. */
const LEFT_OUT = new Set(['.git', '__macosx', '.ds_store']);
/** The part of a path, from its beginning, that is not taken over; null for a path that is. */
export function leftOut(path: string): string | null {
  const parts = path.split('/');
  const at = parts.findIndex((p) => LEFT_OUT.has(p.toLowerCase()));
  return at < 0 ? null : parts.slice(0, at + 1).join('/');
}

/**
 * Unpacks an archive of a stranger into an empty folder. One entry that is not a plain file at a plain place refuses all
 * of it, since such an archive was not made by accident. Its own word on a size counts for nothing: what comes out is
 * counted. An archive in it stays the file that it is.
 */
export async function unpackInto(bytes: Buffer, to: string): Promise<{ left: string[] }> {
  const names = new Names();
  const left = new Set<string>();
  const all = entriesOf(bytes);
  if (all.length > MAX_ENTRIES) refuse('it holds more than 2,000 files');
  const files: { path: string; entry: Packed }[] = [];
  // The whole list is judged before the first byte is written.
  for (const entry of all) {
    const isFolder = entry.name.endsWith('/');
    const path = isFolder ? entry.name.slice(0, -1) : entry.name;
    requireSound(path);
    if (entry.fault?.fault === 'link') refuse('it holds a link', path);
    if (entry.fault !== undefined) refuse(`a file in it cannot be read: ${entry.fault.note ?? ''}`, path);
    names.take(path, !isFolder);
    const out = leftOut(path);
    if (out !== null) left.add(out);
    else if (!isFolder) files.push({ path, entry });
  }
  if (files.length > COPY_LIMITS.files) refuse('it holds more than 2,000 files');
  let sum = 0;
  for (const { path, entry } of files) {
    const data = await unpacked(bytes, entry, path);
    if ((sum += data.byteLength) > COPY_LIMITS.allBytes) refuse('it is larger than 50 MB once unpacked');
    const at = join(to, path);
    await mkdir(dirname(at), { recursive: true, mode: 0o700 });
    await writeFile(at, data, { flag: 'wx', mode: entry.runs ? 0o700 : 0o600 });
  }
  return { left: [...left] };
}

async function unpacked(bytes: Buffer, entry: Packed, path: string): Promise<Uint8Array> {
  try {
    return await bytesOf(bytes, entry, COPY_LIMITS.fileBytes);
  } catch (e) {
    if (!(e instanceof Unread)) throw e;
    if (e.reason === 'too_large') return refuse('a file is larger than 10 MB', path);
    return refuse(`a file in it cannot be read: ${e.message}`, path);
  }
}

export function requireSound(path: string): void {
  const parts = path.split('/');
  if (path.startsWith('/') || /^[a-z]:/i.test(path))
    refuse('a path in it does not begin in the archive', path);
  if (parts.some((p) => p === '..' || p === '.')) refuse('a path in it leads out of the archive', path);
  if (parts.includes('')) refuse('a path in it is none', path);
  // A name that is no UTF-8 stands here with the sign for it.
  if (/[\\\p{Cc}\ufffd]/u.test(path)) refuse('a file has an odd name', path);
  if (parts.length > MAX_DEPTH) refuse('the folders are too deep', path);
  if (Buffer.byteLength(path) > MAX_PATH || parts.some((p) => Buffer.byteLength(p) > MAX_NAME))
    refuse('a file has too long a name', path);
}

/** Every name of the archive, with the folders on the way to it. The disk of a Mac takes some different names for one. */
export class Names {
  readonly #all = new Map<string, { name: string; isFile: boolean }>();

  take(path: string, isFile: boolean): void {
    const parts = path.split('/');
    for (let n = 1; n <= parts.length; n++) {
      const name = parts.slice(0, n).join('/');
      const isThis = isFile && n === parts.length;
      const there = this.#all.get(foldedName(name));
      if (there === undefined) this.#all.set(foldedName(name), { name, isFile: isThis });
      else if (there.name !== name) refuse('two names in it are the same but for capitals or accents', path);
      else if (there.isFile || isThis) refuse('one name in it is there twice', path);
    }
  }
}
