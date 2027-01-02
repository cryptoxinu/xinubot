import { constants } from 'node:fs';
import { type FileHandle, lstat, open, readdir, realpath } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { basename, isAbsolute, join, sep } from 'node:path';
import { XinuError } from '../../errors.ts';
import { LIMITS, Room, closedBy, mostOf } from './sorting.ts';
import { type Entry, type Source, Unread } from './types.ts';

const refuse = (reason: string, why: string): never => {
  throw new XinuError('invalid_argument', why, { field: 'root', reason });
};
const codeOf = (e: unknown): string => String((e as { code?: unknown } | null)?.code);
const isIn = (path: string, folder: string): boolean =>
  path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);

/** A folder of macOS that needs the owner's leave. A copy in a plain folder needs none. */
const closed = (): never => {
  throw new XinuError(
    'permission_missing',
    'macOS does not let Xinu Bot read this folder. Copy it to a plain folder, such as one in your home folder, and pick that',
    { field: 'root', reason: 'closed' },
  );
};

/** The folder as the disk names it (rule 3). `own`: the data of this program. */
export async function rootOf(given: string, own: string): Promise<string> {
  if (!isAbsolute(given) || given.includes('\0')) return refuse('no_folder', 'this is no folder');
  const { homedir, uid } = userInfo();
  try {
    const path = await realpath(given);
    const there = await lstat(path);
    if (!there.isDirectory()) return refuse('no_folder', 'this is no folder');
    const [home, data] = await Promise.all([realpath(homedir), realpath(own)]);
    if (path === '/') return refuse('whole_disk', 'this is the whole disk; pick the folder of the assistant');
    if (path === home)
      return refuse('home_folder', 'this is all of your home folder; pick the folder of the assistant');
    if (isIn(path, data)) return refuse('own_data', 'this belongs to Xinu Bot itself');
    if (there.uid !== uid) return refuse('not_yours', 'this folder belongs to another user of this Mac');
    await readdir(path);
    return path;
  } catch (e) {
    if (e instanceof XinuError) throw e;
    if (['EPERM', 'EACCES'].includes(codeOf(e))) return closed();
    return refuse('no_folder', 'this is no folder');
  }
}

/** Lists a folder, the files of each level before what lies deeper. No link is followed, and nothing is opened. */
export async function scanFolder(root: string, own: string): Promise<Source> {
  const data = await realpath(own);
  const room = new Room();
  const entries: Entry[] = [];
  const known = new Map<string, bigint>();
  const folders: { path: string; level: number }[] = [{ path: '', level: 0 }];
  for (let next = folders.shift(); next !== undefined; next = folders.shift()) {
    const { path: at, level } = next;
    if (at !== '' && (level > LIMITS.levels || !room.hasRoom)) {
      entries.push(room.put(at, 0, { fault: 'over_limit', note: 'a folder that was not looked into' }));
      continue;
    }
    let names: string[];
    try {
      names = (await readdir(join(root, at))).sort();
    } catch {
      entries.push(room.put(at, 0, { fault: 'unreadable', note: 'a folder that cannot be listed' }));
      continue;
    }
    if (at !== '' && names.length === 0)
      entries.push(room.put(at, 0, { fault: 'empty', note: 'an empty folder' }));
    for (const name of names) {
      const path = `${at}${name}`;
      const there = await lstat(join(root, path), { bigint: true }).catch(() => null);
      if (there === null) entries.push(room.put(path, 0, { fault: 'unreadable' }));
      else if (there.isSymbolicLink()) entries.push(room.put(path, 0, { fault: 'link' }));
      else if (there.isDirectory()) {
        const fault = isIn(join(root, path), data) ? OWN : closedBy(path, true);
        if (fault === null) folders.push({ path: `${path}/`, level: level + 1 });
        else entries.push(room.put(`${path}/`, 0, fault));
      } else if (!there.isFile())
        entries.push(room.put(path, 0, { fault: 'unreadable', note: 'no plain file' }));
      else {
        known.set(path, there.ino);
        entries.push(
          room.put(path, Number(there.size), closedBy(path, false) ?? undefined, Number(there.mtimeMs)),
        );
      }
    }
  }
  return {
    ...{ name: basename(root), entries },
    async read(path) {
      const first = await readOnce(root, path, known.get(path)).catch(unread);
      if (first !== null) return first;
      const second = await readOnce(root, path).catch(unread);
      if (second !== null) return second;
      throw new Unread('unreadable', 'it changed while it was read');
    },
  };
}
const OWN = { fault: 'not_converted', note: 'the data of Xinu Bot itself' } as const;
const unread = (e: unknown): never => {
  throw e instanceof Unread ? e : new Unread('unreadable', 'it cannot be read');
};

/** Null when it changed meanwhile. `ino`: the file that was listed; another one under its name is not read as that. */
async function readOnce(root: string, path: string, ino?: bigint): Promise<Uint8Array | null> {
  const full = join(root, path);
  // No folder on the way may have become a link since.
  if ((await realpath(full)) !== full) throw new Unread('link', 'it leads elsewhere by now');
  let file: FileHandle | undefined;
  try {
    // A pipe that came to stand there would hold the open for ever.
    file = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = await file.stat({ bigint: true });
    if (!before.isFile()) throw new Unread('unreadable', 'no plain file');
    if (ino !== undefined && before.ino !== ino) return null;
    if (before.size > mostOf(path)) throw new Unread('too_large', 'it has grown');
    const bytes = Buffer.alloc(Number(before.size));
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    const after = await file.stat({ bigint: true });
    const same = after.size === before.size && after.mtimeNs === before.mtimeNs && bytesRead === bytes.length;
    return same ? bytes : null;
  } catch (e) {
    if (codeOf(e) === 'ELOOP') throw new Unread('link', 'it is a link by now');
    throw e;
  } finally {
    await file?.close();
  }
}
