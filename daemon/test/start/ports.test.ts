import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { killOnEnd } from '../support/on-end.ts';

const CHILD = join(import.meta.dirname, '../support/port-child.ts');
const [FILES, EACH, FROM, TO] = [6, 5, 18_000, 18_040];

test('ports: test files that draw at the same time never get the same one, nor one that another looks at', async (t) => {
  const files = Array.from({ length: FILES }, () => {
    const p = spawn(process.execPath, [CHILD, String(EACH), String(FROM), String(TO)], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    killOnEnd(t, p);
    const lines = createInterface(p.stdout)[Symbol.asyncIterator]();
    // Null when it ended before it said something: then the reason is in the log.
    const says = async (): Promise<string | null> => {
      const line = await lines.next();
      return line.done === true ? null : line.value;
    };
    return { p, says, ended: once(p, 'close') };
  });
  for (const f of files) assert.equal(await f.says(), 'ready');
  for (const f of files) f.p.stdin.write('go\n');
  const drawn = await Promise.all(files.map(async (f) => JSON.parse((await f.says()) ?? '[]') as number[]));
  const all = drawn.flat();
  assert.equal(all.length, FILES * EACH, 'each could open what it was given');
  assert.equal(new Set(all).size, all.length, 'no port was given twice');

  // What holds a port is the process, so nothing of it is left behind.
  for (const f of files) f.p.stdin.end();
  for (const f of files) assert.deepEqual(await f.ended, [0, null]);
});
