import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { XinuError } from '../../errors.ts';
import { openReal } from '../paths/open.ts';

/** A larger file is not read by a tool; a command can cut a piece out of it. */
export const MAX_READ_BYTES = 50 * 1024 * 1024;

export const sha256 = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');

/** The whole of a real path that is a plain file, with its mode, its number of names and when it was last changed. */
export async function readWhole(
  real: string,
  max = MAX_READ_BYTES,
): Promise<{ data: Buffer; mode: number; links: number; modifiedAt: number }> {
  const file = await openReal(real, constants.O_RDONLY);
  try {
    const s = await file.stat();
    if (s.isDirectory()) throw new XinuError('invalid_argument', `${real} is a folder; use files.list`);
    if (!s.isFile()) throw new XinuError('invalid_argument', `${real} is no plain file`);
    if (s.size > max)
      throw new XinuError(
        'invalid_argument',
        `${real} has ${s.size} bytes and at most ${max} can be read at once; take a part of it with a command`,
      );
    const modifiedAt = Math.trunc(s.mtimeMs);
    return { data: await file.readFile(), mode: s.mode & 0o7777, links: s.nlink, modifiedAt };
  } finally {
    await file.close();
  }
}
