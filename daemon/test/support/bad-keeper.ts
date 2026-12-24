import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The real keeper, until it gets the order that stands in the file `bad` in the folder of its last argument: then it is
 * silent for good. `once`: only the first one is.
 */
const bad = join(process.argv[4] ?? '', 'bad');
const [order, often] = existsSync(bad) ? readFileSync(bad, 'utf8').split(' ') : [];
process.stdin.on('data', (d) => {
  if (order === undefined || !String(d).includes(order) || !existsSync(bad)) return;
  if (often === 'once') rmSync(bad);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
});
await import('../../src/tools/shell/keeper.ts');
