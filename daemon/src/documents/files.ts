import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { relative } from 'node:path';
import { XinuError } from '../errors.ts';
import type { Labels, Origin } from '@xinu/proto';
import { lookAt } from '../tools/files/outside.ts';
import { type FileParts, type Known, knownOf, nameOf } from '../tools/files/parts.ts';
import { isDigest } from '../tools/files/read.ts';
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
  knownOf: (tag: string) => Known;
  /** Null for a file that the owner has shown once: nothing of it is kept. */
  reference: (tag: string) => Reference | null;
}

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

async function copyReal(real: string, name: string, to: string): Promise<{ tag: string; size: number }> {
  const file = await openReal(real, constants.O_RDONLY);
  try {
    const s = await file.stat();
    if (!s.isFile()) throw new XinuError('invalid_argument', `${name} is no plain file`);
    if (s.size > LIMITS.placeBytes) throw tooBig(LIMITS.placeBytes);
    return await copied(file.createReadStream({ autoClose: false }), to, LIMITS.placeBytes);
  } finally {
    await file.close();
  }
}

/** The document that a path or a digest names, as one conversation may see it (L45, rule 12). */
export async function docFile(p: FileParts, path: string, ctx: ToolContext): Promise<DocFile> {
  if (isDigest(path)) return keptFile(p, path, ctx);
  const at = await lookAt(p, path, ctx);
  const name = nameOf(at);
  return {
    name,
    copy: (to) => copyReal(at.real, name, to),
    knownOf: (tag) => knownOf(p, at, tag, ctx.runId),
    reference: (tag) => referenceOf(p, at, tag, ctx),
  };
}

/** An attachment, by the digest that its message names it with. */
export function keptFile(
  p: Pick<FileParts, 'store'>,
  digest: string,
  ctx: Pick<ToolContext, 'space' | 'blobs' | 'threadId'>,
  name = digest,
): DocFile {
  const row = p
    .store()
    .readTx((r) => r.prepare('SELECT origin, labels FROM blobs WHERE sha256 = ?').get([digest]));
  const labels = row === undefined ? null : (JSON.parse(String(row['labels'])) as Labels);
  if (row === undefined || labels === null || labels.spaces.some((s) => s !== ctx.space))
    throw new XinuError('not_found', 'there is no such file in this conversation');
  const known = { origin: row['origin'] as Origin, labels };
  return {
    name,
    copy: (to) => copied(ctx.blobs.open(digest), to, LIMITS.sentBytes),
    knownOf: () => known,
    reference: () => ({ place: `blob:${digest}`, ...privately(p, ctx.threadId) }),
  };
}

function referenceOf(p: FileParts, at: Resolved, tag: string, ctx: ToolContext): Reference | null {
  const { inWorkspace, folderId, real } = at;
  if (inWorkspace !== undefined) {
    // An attachment is the same file in every run and conversation that has it.
    const isAttached =
      inWorkspace.startsWith('files/in/') &&
      p.store().readTx((r) => r.prepare('SELECT 1 AS n FROM blobs WHERE sha256 = ?').get([tag])) !==
        undefined;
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
