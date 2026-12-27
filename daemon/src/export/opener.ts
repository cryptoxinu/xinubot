import { text } from 'node:stream/consumers';
import { XinuError } from '../errors.ts';
import { openExport } from './open.ts';

/**
 * The program with which Xinu Host opens an export. The file and the folder are its arguments. The key comes on stdin, as
 * every program of the account can read the arguments of another one. Each answer is a line of JSON on stdout: first that
 * it can be ended without leaving anything, and last what became of it.
 */
const say = (answer: object): void => void process.stdout.write(`${JSON.stringify(answer)}\n`);

const stop = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => stop.abort());
say({ ready: true });

const [file, folder] = process.argv.slice(2);
try {
  if (file === undefined || folder === undefined)
    throw new XinuError('invalid_argument', 'A file and a folder are needed.');
  const key = await text(process.stdin);
  const { files, space, at } = await openExport({ file, key, folder, signal: stop.signal });
  say({ files, space, at });
} catch (e) {
  // None of our own words holds a key or a name out of the file, and those of others may.
  say({ error: e instanceof XinuError ? e.message : 'The export could not be opened.' });
  process.exitCode = 1;
}
