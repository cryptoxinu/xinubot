import { execFile } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { XinuError } from '../../errors.ts';

/** Puts one thing into the Trash of the owner. It rejects when that did not happen; nothing is ever deleted. */
export type ToTrash = (real: string, signal: AbortSignal) => Promise<void>;

const PROGRAM = '/usr/bin/trash';

/** The Trash of whoever runs this. Only `main.ts` may name it, so that no test comes to it by leaving something out. */
export const ownersTrash = (): ToTrash => macTrash(PROGRAM);
/** Where there are no files of the owner, as in the test of a backup. */
export const noTrash: ToTrash = () => Promise.reject(new XinuError('unsupported', 'there is no Trash here'));

export const macTrash =
  (program: string): ToTrash =>
  (real, signal) =>
    new Promise((resolve, reject) => {
      // The path is absolute, so it can be no option.
      execFile(program, [real], { signal, env: {}, timeout: 30_000 }, (e) => {
        if (e === null && lstatSync(real, { throwIfNoEntry: false }) === undefined) resolve();
        else reject(new XinuError('tool_failed', 'the Trash did not take it; it is where it was'));
      });
    });
