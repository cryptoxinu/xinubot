import { constants, lstatSync, realpathSync } from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import { XinuError, diskError } from '../../errors.ts';

/** macOS: fails when any part of the path is a link; it does not go together with O_NOFOLLOW. Others have no such flag. */
const NO_LINKS = process.platform === 'darwin' ? 0x20000000 : constants.O_NOFOLLOW;

const codeOf = (e: unknown): string => {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : '';
};

/** The words for the model when the disk says no. `name`: the path as the model may see it. */
export function pathError(e: unknown, name: string): unknown {
  switch (codeOf(e)) {
    case 'ENOENT':
      return new XinuError('not_found', `there is nothing at ${name}`);
    case 'ENOTDIR':
      return new XinuError('not_found', `a part of ${name} is a file and not a folder`);
    case 'EISDIR':
      return new XinuError('invalid_argument', `${name} is a folder; use files.list`);
    case 'EPERM':
    case 'EACCES':
      return new XinuError(
        'permission_missing',
        `macOS does not let Xinu Bot open ${name}. Tell the owner which folder it is; no other way leads there.`,
      );
    case 'ELOOP':
      return new XinuError('conflict', `a link was put into the way to ${name}; look again and repeat`);
    default:
      return diskError(e);
  }
}

/**
 * Opens a path that `PathGuard` has resolved. A link that was put into it since is not followed, and the opened file is
 * held against the path once more.
 */
export async function openReal(real: string, flags: number, mode = 0o600): Promise<FileHandle> {
  let file: FileHandle | null = null;
  try {
    // Without O_NONBLOCK a named pipe would hold us until somebody writes to it.
    file = await open(real, flags | NO_LINKS | constants.O_NONBLOCK, mode);
    const opened = await file.stat();
    const there = lstatSync(real);
    if (realpathSync.native(real) !== real || opened.ino !== there.ino || opened.dev !== there.dev)
      throw new XinuError('conflict', `${real} changed while it was opened; look again and repeat`);
    return file;
  } catch (e) {
    await file?.close();
    throw e instanceof XinuError ? e : pathError(e, real);
  }
}
