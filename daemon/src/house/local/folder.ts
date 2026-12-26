import { mkdirSync } from 'node:fs';

/**
 * Makes the folder of the house in the data folder, and never the data folder itself: a program that ends while that is
 * taken away would else bring it back. False when it is gone. Inside its profile it may not make it at all: Xinu Host has
 * made it before the start.
 */
export function ownFolder(dir: string): boolean {
  try {
    mkdirSync(dir, { mode: 0o700 });
    return true;
  } catch (e) {
    const { code } = e as NodeJS.ErrnoException;
    if (code === 'EEXIST') return true;
    if (code === 'ENOENT' || code === 'EPERM') return false;
    throw e;
  }
}
