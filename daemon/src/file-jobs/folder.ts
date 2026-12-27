import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, rm } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { XinuError } from '../errors.ts';

/** In the data folder. Xinu Host knows the same place, and reads and writes for a job nowhere else. */
const PLACE = ['work', 'file-jobs'];
/** What one new file may be, as the keeper of the files reads no larger one back. */
const MOST = 50 * 1024 * 1024;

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

/** A file of the job, read once for all. A link is not followed: a worker that read a hostile file may have put it there. */
export async function readIn(folder: string, name: string): Promise<Buffer> {
  const file = await open(
    join(folder, name),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const facts = await file.stat();
    if (!facts.isFile()) throw new XinuError('tool_failed', 'the new file is no file');
    if (facts.size > MOST) throw new XinuError('too_large', 'the new file would be larger than 50 MB');
    return await file.readFile();
  } finally {
    await file.close();
  }
}
