import { constants, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { XinuError } from '../../errors.ts';
import { openReal } from '../../tools/paths/open.ts';

/** The longest text that is read out of a plug-in: a manifest, a command or the list of its servers. */
export const MAX_TEXT = 1_000_000;

/** One file below a folder, read once. No link is followed, on no part of the way. */
export async function bytesIn(root: string, path: string, most: number): Promise<Uint8Array> {
  const file = await openReal(join(realpathSync.native(root), path), constants.O_RDONLY);
  try {
    const s = await file.stat();
    if (!s.isFile()) throw new XinuError('invalid_argument', 'this is no file', { path });
    const data = Buffer.alloc(Math.min(s.size, most) + 1);
    let at = 0;
    for (let n = 1; n > 0 && at < data.length; at += n)
      ({ bytesRead: n } = await file.read(data, at, data.length - at, at));
    if (at > most) throw new XinuError('invalid_argument', `a file has more than ${most} bytes`, { path });
    return data.subarray(0, at);
  } finally {
    await file.close();
  }
}

export async function textIn(root: string, path: string, most = MAX_TEXT): Promise<string> {
  const text = plainText(await bytesIn(root, path, most));
  if (text === null) throw new XinuError('invalid_argument', 'this file is no text', { path });
  return text;
}
/** Null for what is no text. */
export function plainText(data: Uint8Array): string | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
    return text.includes('\0') ? null : text;
  } catch {
    return null; // a picture, a program or another writing
  }
}

export async function jsonIn(root: string, path: string): Promise<unknown> {
  const text = await textIn(root, path);
  try {
    return JSON.parse(text);
  } catch {
    throw new XinuError('invalid_argument', `${path} is no JSON`, { path });
  }
}
