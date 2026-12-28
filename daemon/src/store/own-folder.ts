import { closeSync, constants, fstatSync, openSync } from 'node:fs';

/** Which folder it is, whatever its name leads to later. */
export interface FolderId {
  dev: number;
  ino: number;
}

/** Of the folder itself. A link in its place is refused and never followed. */
export function folderId(path: string): FolderId {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const { dev, ino } = fstatSync(fd);
    return { dev, ino };
  } finally {
    closeSync(fd);
  }
}

/** Before anything below it goes: this is still the folder that was meant. */
export function requireSame(path: string, id: FolderId): void {
  const now = folderId(path);
  if (now.dev !== id.dev || now.ino !== id.ino)
    throw new Error('the folder was replaced, so nothing in it goes');
}
