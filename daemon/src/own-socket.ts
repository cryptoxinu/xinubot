import { lstatSync, rmSync } from 'node:fs';
import { XinuError } from './errors.ts';

/** The system takes no longer name for a socket, in bytes, on a Mac. */
const MAX_PATH = 103;

/**
 * Before one listens at this path, in a folder that only this account can enter: a socket that a crash left behind is
 * taken away. The lock of the data folder is held, so nobody listens there.
 */
export function clearForSocket(path: string): void {
  if (Buffer.byteLength(path) > MAX_PATH)
    throw new XinuError('invalid_argument', 'the path of the data folder is too long for a socket');
  const there = lstatSync(path, { throwIfNoEntry: false });
  if (there !== undefined && !there.isSocket())
    throw new XinuError('conflict', 'something that is no socket is in the place of the socket');
  rmSync(path, { force: true });
}
