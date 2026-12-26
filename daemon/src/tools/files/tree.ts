import { createHash } from 'node:crypto';
import { constants, lstatSync, readlinkSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { systemClock } from '../../clock.ts';
import { XinuError } from '../../errors.ts';
import { openReal, pathError } from '../paths/open.ts';

/** What takes longer to read is not moved in one piece. */
const MOST_MS = 10_000;

/**
 * One digest over all that is at a real path: the kind, the path in it, the mode, where a link leads and the bytes of
 * each file. What the owner allows is a folder as it is then, and a moment later it is another one or the same.
 */
export async function treeDigest(root: string, mostMs = MOST_MS): Promise<string> {
  const until = systemClock.now() + mostMs;
  const whole = createHash('sha256');
  const inTime = (): void => {
    if (systemClock.now() > until)
      throw new XinuError('invalid_argument', `${root} is too large to be checked in one go. Do it in parts`);
  };
  const add = async (relPath: string): Promise<void> => {
    inTime();
    const path = join(root, relPath);
    const s = lstatSync(path);
    const [kind, says] = s.isDirectory()
      ? ['folder', null]
      : s.isSymbolicLink()
        ? ['link', readlinkSync(path)]
        : s.isFile()
          ? ['file', await digestOf(path, inTime)]
          : ['other', null];
    whole.update(`${JSON.stringify([kind, relPath, s.mode & 0o7777, says])}\n`);
    if (kind === 'folder') for (const name of (await readdir(path)).sort()) await add(join(relPath, name));
  };
  try {
    await add('');
  } catch (e) {
    throw e instanceof XinuError ? e : pathError(e, root);
  }
  return whole.digest('hex');
}

/** Throws when it is not the same any more as when that digest was made, or when a part of its path has become a link. */
export async function requireSame(path: string, digest: string): Promise<void> {
  await (await openReal(path, constants.O_RDONLY)).close();
  if ((await treeDigest(path)) !== digest)
    throw new XinuError('conflict', `${path} has changed meanwhile. Nothing was moved`);
}

/** Of a plain file, however large it is. */
export async function digestOf(path: string, inTime: () => void = () => undefined): Promise<string> {
  const file = await openReal(path, constants.O_RDONLY);
  try {
    const digest = createHash('sha256');
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      inTime();
      digest.update(chunk as Buffer);
    }
    return digest.digest('hex');
  } finally {
    await file.close();
  }
}
