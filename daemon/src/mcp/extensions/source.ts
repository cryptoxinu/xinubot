import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import type { Json, JsonObject } from '@xinu/proto';
import { MAX_ARCHIVE } from '../../bots/import/archive.ts';
import { XinuError } from '../../errors.ts';
import type { BlobStore } from '../../store/index.ts';
import type { Folder, Folders } from '../../tools/paths/folders.ts';
import { isIn } from '../../tools/paths/guard.ts';
import { pathOf } from '../begin.ts';
import { checkPlace } from '../config.ts';
import { leftOut, unpackInto } from './archive.ts';
import { MOST_OF_NAME, entryIn } from './catalogue.ts';
import { type GitWish, nameOfRepository, wishOf } from './git/address.ts';
import type { Fetched } from './git/fetch.ts';
import { type LinkSource, linkOf } from './git/link.ts';
import { type Clean, type FileSource, type ImportSource, isObject } from './types.ts';

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const BLOB = /^[0-9a-f]{64}$/;
const wrong = (field: string, why: string): never => {
  throw new XinuError('invalid_argument', why, { field });
};
const only = (o: JsonObject, ...keys: string[]): void => {
  const more = Object.keys(o).find((k) => !keys.includes(k));
  if (more !== undefined) wrong('source', 'the source says something that nobody reads');
};

export interface PlugInInput {
  /** A link is read once, and what it names is what the report keeps as the source. */
  source: ImportSource | LinkSource;
  /** Where the folder is open. */
  space: string;
}
/** `POST /imports` with `{source, space?}`. */
export function inputOf(body: JsonObject): PlugInInput {
  const { source, space = 'personal', ...more } = body;
  if (Object.keys(more).length > 0 || typeof space !== 'string') return wrong('input', 'this is no import');
  return { source: sourceOf(source), space };
}
function sourceOf(v: Json | undefined): ImportSource | LinkSource {
  if (!isObject(v)) return wrong('source', 'source says what is to be imported');
  const { kind, id, entry } = v;
  if (kind === 'previous') {
    only(v, 'kind', 'id');
    return typeof id === 'string' && ID.test(id) ? { kind, id } : wrong('id', 'this names no plug-in');
  }
  if (kind === 'git') {
    only(v, 'kind', 'url', 'commit', 'version', 'subdir');
    return { kind, ...wishOf(v) };
  }
  if (kind === 'link') {
    only(v, 'kind', 'link', 'version');
    return linkOf(v);
  }
  if (kind !== 'catalogue') return fileSourceOf(v);
  only(v, 'kind', 'in', 'entry');
  const inside = isObject(v['in']) ? fileSourceOf(v['in']) : wrong('in', 'in says where the catalogue is');
  if (entry === undefined) return { kind, in: inside };
  if (typeof entry !== 'string' || entry === '' || [...entry].length > MOST_OF_NAME)
    return wrong('entry', 'entry is a name in the catalogue');
  return { kind, in: inside, entry };
}
function fileSourceOf(v: JsonObject): FileSource {
  if (v['kind'] === 'folder') {
    only(v, 'kind', 'place');
    return { kind: 'folder', place: checkPlace(v['place']) };
  }
  if (v['kind'] !== 'archive')
    return wrong('kind', 'a plug-in comes from a folder, an archive or a catalogue');
  only(v, 'kind', 'blob');
  const { blob } = v;
  return typeof blob === 'string' && BLOB.test(blob)
    ? { kind: 'archive', blob }
    : wrong('blob', 'this names no file');
}
/** The file or the folder behind a source, or null for one that is here already or is on the web. */
export const filesOfSource = (s: ImportSource | LinkSource): FileSource | null =>
  s.kind === 'previous' || s.kind === 'git' || s.kind === 'link' ? null : s.kind === 'catalogue' ? s.in : s;

/**
 * The same source once the owner has opened its folder anew, as after a restore: that folder has another id now, or lies in
 * a wider one. `pathOf`: where the folder of an id was.
 */
export function sourceNow(
  s: ImportSource,
  /** Asked only of a source that is a folder: the part that knows them can be off. */
  opened: () => readonly Folder[],
  pathOf: (folderId: string) => string | null,
): ImportSource {
  const files = filesOfSource(s);
  if (files?.kind !== 'folder') return s;
  const open = opened();
  if (open.some((f) => f.id === files.place.folderId)) return s;
  const was = pathOf(files.place.folderId);
  const now = was === null || was === '' ? undefined : open.find((f) => isIn(was, f.path));
  if (was === null || now === undefined) return s;
  const relPath = join(relative(now.path, was), files.place.relPath);
  const place = { folderId: now.id, relPath: relPath === '.' ? '' : relPath };
  const next: FileSource = { kind: 'folder', place };
  return s.kind === 'catalogue' ? { ...s, in: next } : next;
}

export interface Staged {
  /** A real folder, which is still the owner's own when it is a source of the kind `folder`. */
  root: string;
  /** What it is called where nothing in it says so. */
  name: string;
  left: string[];
  done: () => Promise<void>;
}
export interface SourceParts {
  blobs: () => Pick<BlobStore, 'open'>;
  folders: () => Folders;
  /** A folder of ours for what is unpacked. */
  scratch: string;
}

/** Makes the files of a source reachable as one folder. It runs nothing, and writes nothing beside the scratch folder. */
export async function stage(p: SourceParts, source: FileSource, space: string): Promise<Staged> {
  if (source.kind === 'folder') {
    const open = pathOf(p.folders(), { folderId: source.place.folderId, relPath: '' }, space);
    const root = below(open, source.place.relPath);
    return { root, name: basename(root), left: [], done: () => Promise.resolve() };
  }
  const bytes = await bytesOfBlob(p.blobs(), source.blob);
  const root = join(p.scratch, randomUUID());
  const done = (): Promise<void> => rm(root, { recursive: true, force: true });
  try {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const { left } = await unpackInto(bytes, root);
    const top = await onlyFolderIn(root);
    return { root: top === null ? root : join(root, top), name: top ?? 'plug-in', left, done };
  } catch (e) {
    await done();
    throw e;
  }
}
/** Lays what was fetched into a folder of ours. Every path of it was judged when it was read. */
export async function stageFetched(p: Pick<SourceParts, 'scratch'>, got: Fetched): Promise<Staged> {
  const root = join(p.scratch, randomUUID());
  const done = (): Promise<void> => rm(root, { recursive: true, force: true });
  try {
    await mkdir(root, { recursive: true, mode: 0o700 });
    for (const { path, data, runs } of got.files) {
      const at = join(root, path);
      await mkdir(dirname(at), { recursive: true, mode: 0o700 });
      await writeFile(at, data, { flag: 'wx', mode: runs ? 0o700 : 0o600 });
    }
    return { root, name: nameOfRepository(got.at), left: got.left, done };
  } catch (e) {
    await done();
    throw e;
  }
}
/** The folder of one entry of a catalogue in the place of the whole, or the repository where it is to be fetched. */
export async function stageEntry(all: Staged, entry: string, clean: Clean): Promise<Staged | GitWish> {
  const { at, name } = await entryIn(all.root, hasIn(all.root), entry, clean);
  if ('git' in at) return at.git;
  const { path } = at;
  const left = all.left.flatMap((p) =>
    path === '' ? [p] : p.startsWith(`${path}/`) ? [p.slice(path.length + 1)] : [],
  );
  return { root: below(all.root, path), name, left, done: all.done };
}
export const hasIn =
  (root: string) =>
  (path: string): boolean =>
    existsSync(join(root, path));

/** A folder below one that is open. A link on the way there would lead to what the owner has not opened. */
function below(root: string, path: string): string {
  const top = realOf(root);
  const at = realOf(join(top, path));
  if (at !== join(top, path) || !isIn(at, top))
    throw new XinuError(
      'invalid_argument',
      'the way to this folder leads over a link, or is written in other letters',
      { field: 'source' },
    );
  return at;
}
function realOf(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    throw new XinuError('not_found', 'there is no such folder', { field: 'source' });
  }
}

/** Folders with a meaning in a plug-in. One of them alone is the plug-in's own, and not the folder around it. */
const OWN = new Set(['skills', 'commands', 'hooks', 'agents', '.claude-plugin', '.cursor-plugin']);
/** As a Mac packs a folder: with the folder itself around everything. */
async function onlyFolderIn(root: string): Promise<string | null> {
  const all = await readdir(root, { withFileTypes: true });
  const [one] = all;
  return all.length === 1 && one?.isDirectory() === true && !OWN.has(one.name) ? one.name : null;
}

async function bytesOfBlob(blobs: Pick<BlobStore, 'open'>, sha256: string): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of blobs.open(sha256)) {
    if ((size += part.byteLength) > MAX_ARCHIVE)
      throw new XinuError('invalid_argument', 'the archive is larger than 100 MB', { field: 'blob' });
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/** What is not taken from a folder of the owner. `left` hears of each. */
export const leaving =
  (left: Set<string>) =>
  (path: string): boolean => {
    const out = leftOut(path);
    if (out !== null) left.add(out);
    return out !== null;
  };
