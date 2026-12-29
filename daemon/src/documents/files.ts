import { createHash } from 'node:crypto';
import { constants, realpathSync, statSync } from 'node:fs';
import { type FileHandle, open, rm } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { Readable } from 'node:stream';
import { XinuError } from '../errors.ts';
import { isForeign } from '../store/guests.ts';
import { fromHost, placeOf } from '../tools/files/host-folder.ts';
import { heldFile } from '../tools/files/attachments.ts';
import { type FileParts, type Known, knownAt, labelsOutside, nameOf, ownIn } from '../tools/files/parts.ts';
import { isDigest } from '../tools/files/read.ts';
import { lookAt } from '../tools/files/reading.ts';
import { type Resolved, isIn, chosenIn } from '../tools/paths/guard.ts';
import { openReal } from '../tools/paths/open.ts';
import { isSensitive } from '../tools/paths/sensitive.ts';
import type { ToolContext } from '../tools/types.ts';
import { DocFault, LIMITS } from './limits.ts';
import { type Source, Unread } from './parser-process.ts';

/** What a file is read for: a call of a tool, or a view that is drawn anew. */
export type ReadFor = Pick<ToolContext, 'runId' | 'threadId' | 'space' | 'blobs' | 'approved'>;

/** What a reference to a file is kept under, and who finds it. */
export interface Reference {
  /** `blob:<digest>`, `folder:<id>/<path>` or `files/<path>` of one conversation. */
  place: string;
  /** Only for a file that no other conversation sees. */
  thread?: string;
  /** The folder of the owner that it lies in. */
  folder?: string;
}
/** A file in a folder that the owner opened, by which code finds it again when no run has asked for it. */
export interface FolderPlace {
  folderId: string;
  relPath: string;
}
export interface DocFile extends Source {
  knownOf: (tag: string) => Promise<Known>;
  /** Only for a file in a folder of the owner. */
  place?: FolderPlace;
  /** Null for a file that the owner has shown once: nothing of it is kept. */
  reference: (tag: string) => Reference | null;
}

/** Lines that stand in a message. They are no file, so nothing is kept of them beside the message. */
export interface PlainText {
  text: Buffer;
  known: Known;
}
export const textFile = ({ text, known }: PlainText): DocFile => ({
  name: 'the text',
  copy: (to) => copied(Readable.from([text]), to, LIMITS.sentBytes),
  knownOf: () => Promise.resolve(known),
  reference: () => null,
});

/** Bytes of ours, for whoever works on them or checks them. */
export const madeFile = (name: string, bytes: Uint8Array): Source => ({
  name,
  copy: (to) => copied(Readable.from([bytes]), to, LIMITS.placeBytes),
});

/** Copies what a stream gives, and stops at the limit before it is on the disk. */
async function copied(
  from: AsyncIterable<Uint8Array>,
  to: string,
  most: number,
): Promise<{ tag: string; size: number }> {
  const hash = createHash('sha256');
  let size = 0;
  const file = await open(to, 'wx', 0o600);
  try {
    for await (const chunk of from) {
      size += chunk.byteLength;
      if (size > most) throw tooBig(most);
      hash.update(chunk);
      await file.writeFile(chunk);
    }
  } finally {
    await file.close();
  }
  return { tag: hash.digest('hex'), size };
}
const tooBig = (most: number): Unread =>
  new Unread(
    new DocFault('too_large', `the file is larger than ${most / 1024 / 1024} MB. Ask for a part of it`),
    '',
  );

type Read = (file: FileHandle) => AsyncIterable<Uint8Array>;
const readAll: Read = (file) => file.createReadStream({ autoClose: false });
/** Copies a file as it was at one moment. Null when it was written meanwhile: the copy may be half old and half new. */
async function copyOnce(
  real: string,
  name: string,
  to: string,
  read: Read,
): Promise<{ tag: string; size: number } | null> {
  const file = await openReal(real, constants.O_RDONLY);
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile()) throw new XinuError('invalid_argument', `${name} is no plain file`);
    if (before.size > LIMITS.placeBytes) throw tooBig(LIMITS.placeBytes);
    const copy = await copied(read(file), to, LIMITS.placeBytes);
    const after = await file.stat({ bigint: true });
    const isSame =
      after.size === before.size &&
      after.mtimeNs === before.mtimeNs &&
      after.ctimeNs === before.ctimeNs &&
      BigInt(copy.size) === before.size;
    return isSame ? copy : null;
  } finally {
    await file.close();
  }
}
/** An app that saves the file is given a second chance to be done; a copy that is not of one moment is never read. */
export async function copyReal(
  real: string,
  name: string,
  to: string,
  read: Read = readAll,
): Promise<{ tag: string; size: number }> {
  for (let tries = 0; tries < 2; tries++) {
    if (tries > 0) await rm(to, { force: true });
    const copy = await copyOnce(real, name, to, read);
    if (copy !== null) return copy;
  }
  throw new Unread(new DocFault('conflict', `${name} is being written right now. Try again in a moment`), '');
}

/** The document that a path or a digest names, as one conversation may see it (L45, rule 12). */
export async function docFile(p: FileParts, path: string, ctx: ReadFor): Promise<DocFile> {
  if (isDigest(path)) return keptFile(p, path, ctx);
  const at = await lookAt(p, path, ctx);
  const name = nameOf(at);
  return {
    name,
    async copy(to) {
      if (!at.hostChoice) return copyReal(at.real, name, to);
      const now = await lookAt(p, path, ctx);
      if (now.folderId !== at.folderId || now.real !== at.real || !p.host)
        throw new XinuError('permission_missing', 'This folder was closed.');
      const file = await fromHost(p.host, placeOf(now), LIMITS.placeBytes);
      return copied(Readable.from([file.data]), to, LIMITS.placeBytes);
    },
    knownOf: (tag) => knownAt(p, at, tag, ctx.runId),
    reference: (tag) => referenceOf(p, at, tag, ctx),
    ...placeIn(p, at, ctx.space),
  };
}
function placeIn(p: FileParts, { folderId, real }: Resolved, space: string): { place?: FolderPlace } {
  const folder = folderId === undefined ? undefined : p.folders.list(space).find((f) => f.id === folderId);
  return folder === undefined ? {} : { place: { folderId: folder.id, relPath: relative(folder.path, real) } };
}

/** `away`: its folder is open and not there now, as on a disk that was taken out. `closed`: nobody may read it any more. */
export type Looked = { real: string; size: number; writtenAt: number } | 'away' | 'closed' | 'gone';
/** The facts of such a file. Nothing of it is read. */
export async function lookIn(
  p: Pick<FileParts, 'folders' | 'host'>,
  space: string,
  at: FolderPlace,
): Promise<Looked> {
  await p.folders.refresh?.();
  const folder = p.folders.list(space).find((f) => f.id === at.folderId);
  if (folder === undefined) return p.folders.isAway(at.folderId) ? 'away' : 'closed';
  try {
    const selected = chosenIn(join(folder.path, at.relPath), p.folders.layers(space));
    if (folder.hostChoice || selected) {
      if (!selected || selected.folderId !== at.folderId || selected.relPath !== at.relPath) return 'closed';
      if (!p.host) return 'away';
      const info = await p
        .host()
        .call('files.stat', { place: placeOf(selected) })
        .catch((e: unknown) =>
          e instanceof XinuError && e.code === 'not_found' ? ('gone' as const) : ('away' as const),
        );
      if (typeof info === 'string') return info;
      if (info.kind !== 'file') return 'gone';
      return { real: selected.real, size: info.size, writtenAt: info.modifiedAt };
    }
    const real = realpathSync.native(join(folder.path, at.relPath));
    // A link may lead out of the folder by now, or into one that is closed.
    const last = p.folders.layers(space).findLast((l) => isIn(real, l.path));
    if (!isIn(real, folder.path) || last?.folder == null || isSensitive(real)) return 'closed';
    if (last.folder.hostChoice) return 'closed';
    const { size, mtimeMs } = statSync(real);
    return { real, size, writtenAt: Math.floor(mtimeMs) };
  } catch {
    return 'gone';
  }
}
/** The same file for a reader. Null when it cannot be read now. */
export async function folderFile(p: FileParts, space: string, at: FolderPlace): Promise<DocFile | null> {
  const found = await lookIn(p, space, at);
  if (typeof found === 'string') return null;
  const { real } = found;
  return {
    name: real,
    async copy(to) {
      const now = await lookIn(p, space, at);
      if (typeof now === 'string' || now.real !== real)
        throw new XinuError('permission_missing', 'This folder was closed.');
      const folder = p.folders.list(space).find((f) => f.id === at.folderId);
      if (!folder) throw new XinuError('permission_missing', 'This folder was closed.');
      if (!folder.hostChoice) return copyReal(real, real, to);
      if (!p.host) throw new XinuError('permission_missing', 'Xinu Host is needed for this file.');
      const file = await fromHost(
        p.host,
        { folderId: folder.hostChoice, relPath: at.relPath },
        LIMITS.placeBytes,
      );
      return copied(Readable.from([file.data]), to, LIMITS.placeBytes);
    },
    async knownOf(tag) {
      const labels = labelsOutside(at);
      return {
        origin: 'untrusted',
        labels: await ownIn(p, at, { ...labels, spaces: [space] }, { paths: [real], digests: [tag] }),
      };
    },
    // Nothing is kept of it for the search: a bot that reads it itself brings it there.
    reference: () => null,
    place: at,
  };
}

/** An attachment, by the digest that its message names it with. */
export function keptFile(
  p: Pick<FileParts, 'store'>,
  digest: string,
  ctx: Pick<ToolContext, 'blobs' | 'threadId'> & { runId?: string },
  name = digest,
): DocFile {
  const { known, isKept } = p.store().readTx((r) => ({
    known: heldFile(r, digest, ctx),
    isKept: isForeign(r, digest, ctx.threadId),
  }));
  if (known === null) throw new XinuError('not_found', 'there is no such file in this conversation');
  return {
    name,
    copy: (to) => copied(ctx.blobs.open(digest), to, LIMITS.sentBytes),
    knownOf: () => Promise.resolve(known),
    // What a guest reads for one call is not kept for the search.
    reference: () => (isKept ? null : { place: `blob:${digest}`, ...privately(p, ctx.threadId) }),
  };
}

function referenceOf(p: FileParts, at: Resolved, tag: string, ctx: ReadFor): Reference | null {
  const { inWorkspace, folderId, real } = at;
  if (inWorkspace !== undefined) {
    // An attachment is the same file in every run and conversation of its space that has it.
    const { isAttached, isKept } = p.store().readTx((r) => ({
      isAttached: inWorkspace.startsWith('files/in/') && heldFile(r, tag, ctx) !== null,
      isKept: isForeign(r, tag, ctx.threadId),
    }));
    if (isKept) return null;
    return isAttached
      ? { place: `blob:${tag}`, ...privately(p, ctx.threadId) }
      : { place: inWorkspace, thread: ctx.threadId };
  }
  const folder = p.folders.list(ctx.space).find((f) => f.id === folderId);
  if (folder === undefined) return null;
  return {
    ...{ place: `folder:${folder.id}/${relative(folder.path, real)}`, folder: folder.id },
    ...privately(p, ctx.threadId),
  };
}

/** A conversation with one other person: what it has read is found in it alone. */
function privately(p: Pick<FileParts, 'store'>, threadId: string): { thread?: string } {
  const row = p
    .store()
    .readTx((r) => r.prepare('SELECT private_to FROM threads WHERE id = ?').get([threadId]));
  return row === undefined || row['private_to'] !== null ? { thread: threadId } : {};
}
