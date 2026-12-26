import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { type FileHandle, open, rm } from 'node:fs/promises';
import { relative } from 'node:path';
import { Readable } from 'node:stream';
import { XinuError } from '../errors.ts';
import { knownFile } from '../store/file-records.ts';
import { type FileParts, type Known, knownAt, nameOf } from '../tools/files/parts.ts';
import { isDigest } from '../tools/files/read.ts';
import { lookAt } from '../tools/files/reading.ts';
import type { Resolved } from '../tools/paths/guard.ts';
import { openReal } from '../tools/paths/open.ts';
import type { ToolContext } from '../tools/types.ts';
import { DocFault, LIMITS } from './limits.ts';
import { type Source, Unread } from './parser-process.ts';

/** What a reference to a file is kept under, and who finds it. */
export interface Reference {
  /** `blob:<digest>`, `folder:<id>/<path>` or `files/<path>` of one conversation. */
  place: string;
  /** Only for a file that no other conversation sees. */
  thread?: string;
  /** The folder of the owner that it lies in. */
  folder?: string;
}
export interface DocFile extends Source {
  knownOf: (tag: string) => Promise<Known>;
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
export async function docFile(p: FileParts, path: string, ctx: ToolContext): Promise<DocFile> {
  if (isDigest(path)) return keptFile(p, path, ctx);
  const at = await lookAt(p, path, ctx);
  const name = nameOf(at);
  return {
    name,
    copy: (to) => copyReal(at.real, name, to),
    knownOf: (tag) => knownAt(p, at, tag, ctx.runId),
    reference: (tag) => referenceOf(p, at, tag, ctx),
  };
}

/** An attachment, by the digest that its message names it with. */
export function keptFile(
  p: Pick<FileParts, 'store'>,
  digest: string,
  ctx: Pick<ToolContext, 'blobs' | 'threadId'>,
  name = digest,
): DocFile {
  const known = p.store().readTx((r) => knownFile(r, digest, ctx.threadId));
  if (known === null) throw new XinuError('not_found', 'there is no such file in this conversation');
  return {
    name,
    copy: (to) => copied(ctx.blobs.open(digest), to, LIMITS.sentBytes),
    knownOf: () => Promise.resolve(known),
    reference: () => ({ place: `blob:${digest}`, ...privately(p, ctx.threadId) }),
  };
}

function referenceOf(p: FileParts, at: Resolved, tag: string, ctx: ToolContext): Reference | null {
  const { inWorkspace, folderId, real } = at;
  if (inWorkspace !== undefined) {
    // An attachment is the same file in every run and conversation of its space that has it.
    const isAttached =
      inWorkspace.startsWith('files/in/') &&
      p.store().readTx((r) => knownFile(r, tag, ctx.threadId)) !== null;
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
