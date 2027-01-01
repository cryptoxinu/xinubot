import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';

/**
 * The most that a kept installation may add to the repository with each release. Most of it is the backup, whose copy of
 * the database is sealed and gets no smaller. Each new table adds a few pages to that copy, so it grows with
 * the program. With the meetings, the offers of a comparison and the other tables of that week it took 6.02 MB.
 */
export const MAX_KEPT_BYTES = 6_500_000;
/** What it may be when it is open. More is not one of ours. */
const MAX_OPEN_BYTES = 200_000_000;
/** It looks back over all of it, since the log of the database repeats its pages. */
const PACK = {
  params: {
    [constants.BROTLI_PARAM_QUALITY]: 9,
    [constants.BROTLI_PARAM_LGWIN]: constants.BROTLI_MAX_WINDOW_BITS,
  },
};
const MARK = Buffer.from('XKEEP1\n');

interface Entry {
  path: string;
  mode: number;
  /** Null: a folder. */
  size: number | null;
}
export interface KeptFile extends Entry {
  content: Buffer;
}

export const isKeep = (content: Buffer): boolean => content.subarray(0, MARK.length).equals(MARK);

/** Everything below a folder, with who may read it, as one file. A link or a socket is refused: nothing kept has one. */
export function packFolder(folder: string): Buffer {
  const entries: Entry[] = [];
  const contents: Buffer[] = [];
  const add = (at: string): void => {
    for (const name of readdirSync(join(folder, at)).sort()) {
      const path = at === '' ? name : `${at}/${name}`;
      const s = lstatSync(join(folder, path));
      const mode = s.mode & 0o777;
      if (s.isDirectory()) {
        entries.push({ path, mode, size: null });
        add(path);
      } else if (s.isFile()) {
        const content = readFileSync(join(folder, path));
        entries.push({ path, mode, size: content.length });
        contents.push(content);
      } else throw new Error(`${path} is no plain file`);
    }
  };
  add('');
  const head = Buffer.from(JSON.stringify(entries));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(head.length);
  return Buffer.concat([MARK, brotliCompressSync(Buffer.concat([length, head, ...contents]), PACK)]);
}

/** What is in one, in its order. Throws for a file that is not whole, or whose paths lead out of a folder. */
export function readKeep(packed: Buffer): KeptFile[] {
  if (!isKeep(packed)) throw new Error('this is no kept installation');
  const all = brotliDecompressSync(packed.subarray(MARK.length), { maxOutputLength: MAX_OPEN_BYTES });
  let at = 4 + all.readUInt32BE(0);
  const entries = JSON.parse(all.toString('utf8', 4, at)) as Entry[];
  const files = entries.map((e) => {
    if (!/^[^/\\\0]+(\/[^/\\\0]+)*$/.test(e.path) || e.path.split('/').some((p) => p === '.' || p === '..'))
      throw new Error('a path in the kept installation leads out of it');
    const content = all.subarray(at, (at += e.size ?? 0));
    if (content.length !== (e.size ?? 0)) throw new Error('the kept installation is not whole');
    return { ...e, content };
  });
  if (at !== all.length) throw new Error('the kept installation holds more than it says');
  return files;
}

/** Puts it into an empty folder. */
export function openKeep(packed: Buffer, folder: string): void {
  const files = readKeep(packed);
  for (const { path, mode, size, content } of files) {
    const to = join(folder, path);
    mkdirSync(dirname(to), { recursive: true });
    if (size === null) mkdirSync(to, { recursive: true });
    else writeFileSync(to, content, { flag: 'wx', mode });
  }
  // The folders last, since one that nobody may write into takes no file.
  for (const { path, mode } of files.toReversed()) chmodSync(join(folder, path), mode);
}
