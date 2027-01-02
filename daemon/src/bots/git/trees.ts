import { type Objects, damaged } from './objects.ts';

const FILE = '100644';
const FOLDER = '40000';
/** A repository of its own inside this one: its name is a commit there, and no object of ours. */
export const LINK = '160000';
interface Entry {
  mode: string;
  oid: string;
}
export type Tree = Map<string, Entry>;
/** Paths with the blob they now hold; null takes the file away. */
export type TreeChange = ReadonlyMap<string, string | null>;

export function readTree(objects: Objects, oid: string): Tree {
  const body = objects.body(oid, 'tree');
  const tree: Tree = new Map();
  for (let at = 0; at < body.length;) {
    const space = body.indexOf(0x20, at);
    const zero = body.indexOf(0, space);
    if (space < 0 || zero < 0 || zero + 21 > body.length) throw damaged(`the folder ${oid}`);
    tree.set(body.toString('utf8', space + 1, zero), {
      mode: body.toString('latin1', at, space),
      oid: body.toString('hex', zero + 1, zero + 21),
    });
    at = zero + 21;
  }
  return tree;
}

/** Git sorts by bytes, and a folder as if its name ended with a slash. */
function writeTree(objects: Objects, tree: Tree): string {
  const rows = [...tree].map(([name, e]) => ({
    ...{ name, ...e },
    sort: Buffer.from(e.mode === FOLDER ? `${name}/` : name),
  }));
  rows.sort((a, b) => a.sort.compare(b.sort));
  return objects.write(
    'tree',
    Buffer.concat(rows.flatMap((r) => [Buffer.from(`${r.mode} ${r.name}\0`), Buffer.from(r.oid, 'hex')])),
  );
}

/** The tree with these files changed. Only the folders on the way to a changed file are read and written. */
export function changedTree(objects: Objects, root: string | null, changes: TreeChange): string {
  return changed(objects, root, changes) ?? writeTree(objects, new Map());
}
function changed(objects: Objects, oid: string | null, changes: TreeChange): string | null {
  const tree: Tree = oid === null ? new Map<string, Entry>() : readTree(objects, oid);
  const below = new Map<string, Map<string, string | null>>();
  for (const [path, blob] of changes) {
    const slash = path.indexOf('/');
    if (slash < 0) {
      if (blob === null) tree.delete(path);
      else tree.set(path, { mode: FILE, oid: blob });
      continue;
    }
    const name = path.slice(0, slash);
    const inner = below.get(name) ?? new Map<string, string | null>();
    below.set(name, inner.set(path.slice(slash + 1), blob));
  }
  for (const [name, inner] of below) {
    const there = tree.get(name);
    const made = changed(objects, there?.mode === FOLDER ? there.oid : null, inner);
    if (made === null) tree.delete(name);
    else tree.set(name, { mode: FOLDER, oid: made });
  }
  return tree.size === 0 ? null : writeTree(objects, tree);
}

/**
 * A tree of another repository written here, with every file passed through `blobFor` and all else as it is. Null leaves
 * a file out.
 */
export function movedTree(
  from: Objects,
  to: Objects,
  root: string,
  blobFor: (path: string, oid: string) => string | null,
): string {
  const move = (oid: string, at: string): string => {
    const tree: Tree = new Map();
    for (const [name, e] of readTree(from, oid)) {
      const path = at === '' ? name : `${at}/${name}`;
      const isFile = /^(?:100|120)/.test(e.mode);
      const made = e.mode === FOLDER ? move(e.oid, path) : isFile ? blobFor(path, e.oid) : e.oid;
      if (made !== null) tree.set(name, { mode: e.mode, oid: made });
    }
    return writeTree(to, tree);
  };
  return move(root, '');
}

/** The blob of a file, or null when there is no such file. */
export function blobAt(objects: Objects, root: string, path: string): string | null {
  const cut = path.lastIndexOf('/');
  const folder = cut < 0 ? root : folderAt(objects, root, path.slice(0, cut));
  const entry = folder === null ? undefined : readTree(objects, folder).get(path.slice(cut + 1));
  return entry === undefined || entry.mode === FOLDER ? null : entry.oid;
}
function folderAt(objects: Objects, root: string, path: string): string | null {
  let oid = root;
  for (const part of path.split('/')) {
    const entry = readTree(objects, oid).get(part);
    if (entry?.mode !== FOLDER) return null;
    oid = entry.oid;
  }
  return oid;
}

/** Every file below a folder with its blob, in order of their paths. */
export function filesUnder(objects: Objects, root: string, prefix = ''): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (oid: string, at: string): void => {
    for (const [name, e] of readTree(objects, oid)) {
      const path = at === '' ? name : `${at}/${name}`;
      if (e.mode === FOLDER) walk(e.oid, path);
      else if (e.mode !== LINK) files.set(path, e.oid);
    }
  };
  const start = prefix === '' ? root : folderAt(objects, root, prefix);
  if (start !== null) walk(start, prefix);
  return files;
}

/** The files that differ, with the blob of each side. A folder that is the same on both is not read. */
export function treeDiff(
  objects: Objects,
  before: string | null,
  after: string | null,
): Map<string, { before: string | null; after: string | null }> {
  const found = new Map<string, { before: string | null; after: string | null }>();
  const walk = (a: string | null, b: string | null, at: string): void => {
    if (a === b) return;
    const entries = (oid: string | null): Tree =>
      oid === null ? new Map<string, Entry>() : readTree(objects, oid);
    const [left, right] = [entries(a), entries(b)];
    for (const name of new Set([...left.keys(), ...right.keys()])) {
      const [x, y] = [left.get(name), right.get(name)];
      if (x?.oid === y?.oid && x?.mode === y?.mode) continue;
      const path = at === '' ? name : `${at}/${name}`;
      const folder = (e: Entry | undefined): string | null => (e?.mode === FOLDER ? e.oid : null);
      const file = (e: Entry | undefined): string | null =>
        e === undefined || e.mode === FOLDER || e.mode === LINK ? null : e.oid;
      if (folder(x) !== null || folder(y) !== null) walk(folder(x), folder(y), path);
      if (file(x) !== file(y)) found.set(path, { before: file(x), after: file(y) });
    }
  };
  walk(before, after, '');
  return found;
}
