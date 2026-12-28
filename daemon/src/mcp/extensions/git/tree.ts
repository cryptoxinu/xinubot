import type { GitObject } from '../../../bots/git/objects.ts';
import { XinuError } from '../../../errors.ts';
import { COPY_LIMITS } from '../../pinned-copy.ts';
import { MAX_ENTRIES, Names, leftOut, requireSound } from '../archive.ts';
import type { Skipped } from '../types.ts';

/** The files of one commit, or of one folder in it. */
export interface TreeFiles {
  files: { path: string; data: Buffer; runs: boolean }[];
  left: string[];
  /** What the repository names and does not hold itself. */
  notes: Skipped[];
}
type Objects = ReadonlyMap<string, GitObject>;

/** As `100644`. */
const MODE_LENGTH = 6;
const FOLDER = '40000';
const RUNS = '100755';
const PLAIN = new Set(['100644', '100664', RUNS]);
const [A_LINK, ANOTHER_REPOSITORY] = ['120000', '160000'];
/** How a file begins that git LFS has put in the place of the real one. */
const LFS = 'version https://git-lfs.github.com/spec/';
const MOST_OF_LFS = 1024;

const refuse = (why: string, path?: string): never => {
  throw new XinuError('invalid_argument', why, path === undefined ? undefined : { path: path.slice(0, 200) });
};
const broken = (): XinuError => new XinuError('tool_failed', 'what the repository has sent is damaged');
function bodyOf(objects: Objects, oid: string, type: GitObject['type']): Buffer {
  const o = objects.get(oid);
  if (o?.type !== type) throw broken();
  return o.body;
}

interface Entry {
  name: string;
  mode: string;
  oid: string;
}
function entriesIn(body: Buffer): Entry[] {
  const entries: Entry[] = [];
  const names = new Set<string>();
  for (let at = 0; at < body.length;) {
    const space = body.indexOf(0x20, at);
    const zero = space < 0 ? -1 : body.indexOf(0, space);
    if (zero < 0 || zero + 21 > body.length) throw broken();
    // Before it is made a text: one of 10 MB could stand in a folder that is named thousands of times.
    if (space - at > MODE_LENGTH) throw broken();
    // Bytes that are no text stand there with the sign for it, which no path may hold.
    const name = body.toString('utf8', space + 1, zero);
    // The folder that is asked for would be the first of them, and what is shown could be the other.
    if (names.has(name)) refuse('one name in it is there twice', name);
    names.add(name);
    entries.push({
      ...{ name, mode: body.toString('latin1', at, space) },
      oid: body.toString('hex', zero + 1, zero + 21),
    });
    at = zero + 21;
    if (entries.length > MAX_ENTRIES) refuse('it holds more than 2,000 files');
  }
  return entries;
}

/**
 * The files of a commit as they are kept: no filter, no line end and no attribute of the repository is applied. One name
 * that is not a plain file at a plain place refuses all of it, as in an archive.
 */
export function filesOfCommit(objects: Objects, commit: string, subdir = ''): TreeFiles {
  const [, root] =
    /^tree ([0-9a-f]{40})\n/.exec(bodyOf(objects, commit, 'commit').toString('latin1', 0, 46)) ?? [];
  if (root === undefined) throw broken();
  let top = root;
  for (const part of subdir === '' ? [] : subdir.split('/')) {
    const next = entriesIn(bodyOf(objects, top, 'tree')).find((e) => e.name === part && e.mode === FOLDER);
    if (next === undefined)
      throw new XinuError('not_found', 'the repository has no such folder', { field: 'subdir' });
    top = next.oid;
  }

  const names = new Names();
  const all: TreeFiles = { files: [], left: [], notes: [] };
  let [seen, bytes] = [0, 0];
  const folders: { path: string; oid: string }[] = [{ path: '', oid: top }];
  for (let at = folders.pop(); at !== undefined; at = folders.pop())
    for (const { name, mode, oid } of entriesIn(bodyOf(objects, at.oid, 'tree'))) {
      // Counted at each place where it stands: a few folders that hold each other can stand for millions.
      if (++seen > MAX_ENTRIES) refuse('it holds more than 2,000 files');
      if (name.includes('/')) refuse('a file has an odd name', name);
      const path = at.path === '' ? name : `${at.path}/${name}`;
      requireSound(path);
      names.take(path, mode !== FOLDER);
      if (leftOut(path) !== null) all.left.push(path);
      else if (mode === FOLDER) folders.push({ path, oid });
      else if (mode === ANOTHER_REPOSITORY)
        all.notes.push({ path, reason: 'another repository, which is not fetched' });
      else if (mode === A_LINK) refuse('it holds a link', path);
      else if (!PLAIN.has(mode)) refuse('it holds something that is no file', path);
      else {
        const data = bodyOf(objects, oid, 'blob');
        if (data.length > COPY_LIMITS.fileBytes) refuse('a file is larger than 10 MB', path);
        if ((bytes += data.length) > COPY_LIMITS.allBytes) refuse('it is larger than 50 MB once unpacked');
        all.files.push({ path, data, runs: mode === RUNS });
        if (all.files.length > COPY_LIMITS.files) refuse('it holds more than 2,000 files');
        if (data.length <= MOST_OF_LFS && data.toString('latin1', 0, LFS.length) === LFS)
          all.notes.push({
            path,
            reason: 'only a pointer: the file itself is kept elsewhere and is not fetched',
          });
      }
    }
  return all;
}
