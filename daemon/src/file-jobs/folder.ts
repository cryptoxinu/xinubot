import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { type FileHandle, mkdir, open, rm } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { XinuError } from '../errors.ts';

/** In the data folder. Xinu Host knows the same place, and reads and writes for a job nowhere else. */
const PLACE = ['work', 'file-jobs'];
/** What one new file may be, as the keeper of the files reads no larger one back. */
export const MOST = 50 * 1024 * 1024;
/** What one step through a file reads. */
const PART = 256 * 1024;

export const sha256Of = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
export const placeOf = (data: string, jobId?: string): string =>
  join(data, ...PLACE, ...(jobId === undefined ? [] : [jobId]));

/** A file as the owner knows it: without its folders, and without the mark of its bytes that `placedName` puts behind it. */
export function plainName(path: string, digest: string): string {
  const ending = extname(path);
  const own = basename(path, ending);
  const mark = `-${digest.slice(0, 6)}`;
  return `${own.length > mark.length && own.endsWith(mark) ? own.slice(0, -mark.length) : own}${ending}`;
}

export async function makeFolder(data: string, jobId: string): Promise<string> {
  const folder = placeOf(data, jobId);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  return folder;
}
export const dropFolder = (data: string, jobId?: string): Promise<void> =>
  rm(placeOf(data, jobId), { recursive: true, force: true, maxRetries: 3 });

/** A link is not followed: a worker that read a hostile file may have put it there. */
const openIn = (folder: string, name: string): Promise<FileHandle> =>
  open(join(folder, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

/** A file of the job in parts, however large it is. */
export async function* partsOf(folder: string, name: string): AsyncGenerator<Buffer> {
  const file = await openIn(folder, name);
  try {
    if (!(await file.stat()).isFile()) throw new XinuError('tool_failed', 'the file is no file');
    // Each part has a buffer of its own, as whoever takes it may keep it.
    for (;;) {
      const { buffer, bytesRead } = await file.read(Buffer.allocUnsafe(PART), 0, PART);
      if (bytesRead === 0) return;
      yield buffer.subarray(0, bytesRead);
    }
  } finally {
    await file.close();
  }
}
export async function digestIn(folder: string, name: string): Promise<{ sha256: string; size: number }> {
  const hash = createHash('sha256');
  let size = 0;
  for await (const part of partsOf(folder, name)) {
    hash.update(part);
    size += part.length;
  }
  return { sha256: hash.digest('hex'), size };
}
/** Into a new file, which only the owner of the daemon can read. */
export async function putParts(
  path: string,
  parts: AsyncIterable<Uint8Array>,
): Promise<{ tag: string; size: number }> {
  const hash = createHash('sha256');
  let size = 0;
  const file = await open(path, 'wx', 0o600);
  try {
    for await (const part of parts) {
      hash.update(part);
      size += part.byteLength;
      await file.writeFile(part);
    }
  } finally {
    await file.close();
  }
  return { tag: hash.digest('hex'), size };
}
export const copyIn = (folder: string, name: string, to: string): Promise<{ tag: string; size: number }> =>
  putParts(to, partsOf(folder, name));
export async function putNew(path: string, bytes: Uint8Array): Promise<void> {
  const file = await open(path, 'wx', 0o600);
  await file.writeFile(bytes).finally(() => file.close());
}

/** A file of the job, read once for all. */
export async function readIn(folder: string, name: string): Promise<Buffer> {
  const file = await openIn(folder, name);
  try {
    const facts = await file.stat();
    if (!facts.isFile()) throw new XinuError('tool_failed', 'the new file is no file');
    if (facts.size > MOST) throw new XinuError('too_large', 'the new file would be larger than 50 MB');
    return await file.readFile();
  } finally {
    await file.close();
  }
}
