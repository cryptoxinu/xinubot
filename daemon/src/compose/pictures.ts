import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Labels } from '@xinu/proto';
import { docFile } from '../documents/files.ts';
import { XinuError } from '../errors.ts';
import type { BlobStore } from '../store/index.ts';
import { MAX_READ_BYTES } from '../tools/files/hash.ts';
import type { FileParts } from '../tools/files/parts.ts';
import type { ToolContext } from '../tools/types.ts';
import { notRead } from './sources.ts';
import { type Block, picturesIn } from './tree.ts';

export interface PictureParts {
  files: () => FileParts;
  /** The folder of the blobs. */
  folder: string;
  /** Has Xinu Host draw a stored picture as a JPEG that is upright and says nothing of the place where it was taken. */
  draw: (blob: string) => Promise<{ sha256: string }>;
}

const isGiven = (b: unknown): b is { id: string; t: 'picture'; file: string } =>
  typeof b === 'object' && b !== null && 't' in b && b.t === 'picture' && 'file' in b;

async function drawnOf(
  p: PictureParts,
  path: string,
  ctx: ToolContext,
): Promise<{ picture: string; labels: Labels }> {
  const file = await docFile(p.files(), path, ctx);
  const at = join(p.folder, `.up-compose-${randomUUID()}`);
  try {
    const { tag } = await file.copy(at).catch(notRead);
    const known = await file.knownOf(tag);
    const about = { ...known, maxBytes: MAX_READ_BYTES, mediaType: 'application/octet-stream' };
    const { sha256 } = await ctx.blobs.put(createReadStream(at), about);
    return { picture: (await p.draw(sha256)).sha256, labels: known.labels };
  } finally {
    await rm(at, { force: true });
  }
}

/** The tree with each file of a picture drawn, so that a later version has the same one whatever becomes of the file. */
export async function withPictures(
  p: PictureParts,
  tree: readonly unknown[],
  old: readonly Block[],
  ctx: ToolContext,
): Promise<{ tree: unknown[]; labels: Labels[] }> {
  const labels: Labels[] = [];
  const known = new Set(picturesIn(old));
  const out: unknown[] = [];
  for (const block of tree) {
    if (isGiven(block)) {
      const { file, ...rest } = block;
      const { picture, labels: of } = await drawnOf(p, file, ctx);
      labels.push(of);
      out.push({ ...rest, picture });
      continue;
    }
    const kept = block as { id: string; t: string; picture?: string };
    if (kept.t === 'picture' && kept.picture !== undefined && !known.has(kept.picture))
      throw new XinuError('invalid_argument', `the block ${kept.id} needs the file of its picture`, {
        field: 'tree',
      });
    out.push(block);
  }
  return { tree: out, labels };
}

/** The bytes of the pictures of a version, as they were drawn. */
export async function bytesOf(
  blobs: Pick<BlobStore, 'open'>,
  pictures: readonly string[],
): Promise<Buffer[]> {
  const all: Buffer[] = [];
  for (const picture of pictures)
    try {
      all.push(Buffer.concat(await Array.fromAsync(blobs.open(picture))));
    } catch {
      throw new XinuError(
        'conflict',
        'a picture of this document is not kept any more. Write the tree with the file of the picture again',
        { field: 'tree' },
      );
    }
  return all;
}
