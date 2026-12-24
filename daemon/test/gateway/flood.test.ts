import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { paired } from '../support/paired.ts';

const SECONDS = 4;
const MB = 1024 * 1024;

test('flood.paired_still_served: 1,000 bad requests a second, and the paired client notices nothing', async (t) => {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  const held = (): number => {
    gc();
    const { heapUsed, external } = process.memoryUsage();
    return heapUsed + external;
  };
  const { g, phone } = await paired(t);
  const thread = g.thread();
  await phone.sync();
  await phone.connect();
  for (let i = 0; i < 20; i++) await phone.send(thread, `warm ${i}`);
  const before = held();

  // Another process, so that only what the daemon keeps is counted here.
  const flood = spawn(
    process.execPath,
    [join(import.meta.dirname, '../support/flood.ts'), String(g.port), String(SECONDS)],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  t.after(() => flood.kill('SIGKILL'));
  const said: string[] = [];
  createInterface(flood.stdout).on('line', (l) => said.push(l));
  const ended = once(flood, 'close');
  let on = true;
  void ended.then(() => (on = false));
  let served = 0;
  let slowest = 0;
  while (on) {
    // On connections of its own each time, as a phone that lost its network comes back.
    if (served % 10 === 9) {
      phone.drop();
      await phone.resume();
    }
    const began = performance.now();
    await phone.send(thread, `message ${served++}`);
    slowest = Math.max(slowest, performance.now() - began);
    // Time passes, so that the daemon does what it does by the clock.
    await g.clock.advance(20);
  }
  const sent = Number(said.at(-1));
  assert.ok(sent >= 1000 * SECONDS, `${sent} bad requests were sent`);
  assert.ok(served > 50, `${served} good requests were served`);
  assert.equal(g.rows('SELECT id FROM messages').length, served + 20);
  await g.clock.advance(20_000);
  const grown = (held() - before) / MB;
  t.diagnostic(`${sent} bad, ${served} good, slowest ${slowest.toFixed()} ms, ${grown.toFixed(1)} MB more`);
  assert.ok(grown < 20, `${grown.toFixed(1)} MB more`);
  const lines = g.f.lines.filter((l) => l.includes('gateway.refused'));
  assert.ok(lines.length > 0 && lines.length <= 10, `${lines.length} lines about it`);
});
