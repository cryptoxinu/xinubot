import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { type FileHandle, open, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { promisify } from 'node:util';
import { brotliCompress } from 'node:zlib';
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

test('clock.slow_steps: each step of a read holds the time, also the closing of its file', async (t) => {
  const path = join(slowFile(t), '../file');
  await writeFile(path, 'a page');
  /** Work for every thread that files are read with, so that the next step has to wait for one. It is not a file itself. */
  const busy = (): Promise<unknown> =>
    Promise.all(Array.from({ length: 8 }, () => promisify(brotliCompress)(randomBytes(300_000))));
  let file: FileHandle | null = null;
  const steps: [string, () => Promise<unknown>][] = [
    ['open', async () => (file = await open(path))],
    ['stat', async () => file?.stat()],
    ['read', async () => file?.read(Buffer.alloc(6), 0, 6, 0)],
    ['close', async () => file?.close()],
    ['readFile', () => readFile(path)],
    ['writeFile', () => writeFile(path, 'another')],
  ];
  for (const [name, step] of steps) {
    const clock = new FakeClock(0);
    const threads = busy();
    let ended = -1;
    const work = step().then(() => (ended = clock.now()));
    await clock.advance(1_000);
    assert.equal(ended, 0, name);
    await Promise.all([work, threads]);
  }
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
