import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The real keeper, until it gets the order that stands in the file `bad` in the folder of its last argument: then it is
 * silent for good. `once`: only the first one is. `names`: the first one answers instead that a process is still there.
 */
const LEFT = { pid: 0, ppid: 1, name: 'one', started: '0.0', memory: 0, cpu: 0 };
const bad = join(process.argv[4] ?? '', 'bad');
process.stdin.on('data', (d) => {
  const [order, often] = existsSync(bad) ? readFileSync(bad, 'utf8').split(' ') : [];
  if (order === undefined || !String(d).includes(order) || !existsSync(bad)) return;
  if (often !== undefined) rmSync(bad);
  if (often === 'names') {
    const write = process.stdout.write.bind(process.stdout);
    process.stdout.write = (answer) => {
      process.stdout.write = write;
      return write(`${JSON.stringify({ ...(JSON.parse(String(answer)) as object), members: [LEFT] })}\n`);
    };
    return;
  }
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
});
await import('../../src/tools/shell/keeper.ts');
