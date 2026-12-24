import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { rest } from '../support/engine-start.ts';
import { FakeClock } from '../support/fake-clock.ts';

/** A pipe has nothing to read until somebody writes: the slow disk of this test. */
function slowFile(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'xinu-rest-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pipe = join(dir, 'pipe');
  execFileSync('/usr/bin/mkfifo', [pipe]);
  return pipe;
}
/** More turns than a test gives to what needs only its turn. */
async function manyTurns(): Promise<void> {
  for (let i = 0; i < 200; i++) await new Promise((resolve) => setImmediate(resolve));
}

test('rest.slow_read: it ends after a read that takes longer than its turns', async (t) => {
  const pipe = slowFile(t);
  let read = '';
  const reading = readFile(pipe, 'utf8').then((text) => (read = text));
  const atEnd = rest().then(() => read);
  await manyTurns();
  await writeFile(pipe, 'late');
  assert.equal(await atEnd, 'late');
  await reading;
});

test('clock.slow_read: no time passes while a file is read, and what waits after it falls due', async (t) => {
  const pipe = slowFile(t);
  const clock = new FakeClock(0);
  const told: string[] = [];
  clock.setTimer(500, () => told.push(`the limit, at ${clock.now()}`));
  const work = readFile(pipe, 'utf8').then((text) => {
    told.push(`${text}, at ${clock.now()}`);
    clock.setTimer(100, () => told.push(`the end, at ${clock.now()}`));
  });
  const passed = clock.advance(1_000);
  await manyTurns();
  const meanwhile = clock.now();
  await writeFile(pipe, 'late');
  await Promise.all([passed, work]);
  assert.equal(meanwhile, 0);
  assert.deepEqual(told, ['late, at 0', 'the end, at 100', 'the limit, at 500']);
});

// `race.expiry_dispatch` failed by this: `race` let the send go on while the clock was still 20 s before the end of the
// approval, so the send was right and the test was wrong.
test('rest.beside_clock: a clock that goes on meanwhile is there first, as the looks of `rest` at the disk hold nobody up', async () => {
  const clock = new FakeClock(0);
  clock.setTimer(500, () => undefined);
  let there = 0;
  void clock.advance(1_000).then(() => (there = clock.now()));
  await rest();
  assert.equal(there, 1_000);
});
