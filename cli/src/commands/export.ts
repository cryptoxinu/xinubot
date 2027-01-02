import { XinuError } from '@xinu/daemon/errors';
import { readOpeningKey } from '@xinu/daemon/export-key';
import { openExport } from '@xinu/daemon/export-open';
import { EXIT, Failure } from '../failure.ts';
import { type Output, inputSecret, when } from '../io.ts';

const ASKS = 'The key of the export, or the recovery key of that day (it is not shown): ';
const STOPS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/** An error of ours goes on with its words; none of them holds a key or a name out of the file. */
async function told<T>(work: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (!(e instanceof XinuError)) throw e;
    throw new Failure(EXIT.failed, e.message, { code: e.code, details: e.details ?? {} });
  }
}

/** Opens an export. It needs no daemon and no folder of ours, so it works on any computer. */
export async function exportOpen(out: Output, file: string, folder: string): Promise<void> {
  const key = await inputSecret(ASKS);
  const stop = new AbortController();
  const end = (): void => stop.abort();
  for (const signal of STOPS) process.on(signal, end);
  try {
    const { files, space, at } = await told(() => openExport({ file, key, folder, signal: stop.signal }));
    out.put(
      { folder, files, space, at },
      `${files} files of ${space}, as of ${when(at)}. Open Start Here.html`,
    );
  } finally {
    for (const signal of STOPS) process.off(signal, end);
  }
}

/** For whoever opens the file with the program `age` and not with ours. */
export async function exportKey(out: Output): Promise<void> {
  const typed = await inputSecret(ASKS);
  const { identity } = await told(() => readOpeningKey(typed));
  out.put({ identity }, identity);
}
