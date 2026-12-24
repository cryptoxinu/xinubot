import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Duplex, Readable } from 'node:stream';
import { type TestContext, test } from 'node:test';
import { FakeHelper } from '../support/fake-helper.ts';
import { killOnEnd } from '../support/on-end.ts';
import { freePort } from '../support/program.ts';
import { tempRoot } from '../support/temp-store.ts';

const MAIN = join(import.meta.dirname, '..', '..', 'src', 'main.ts');
const STEPS = ['guard', 'helper', 'restore', 'store', 'wire', 'reconcile', 'serve', 'work'];

interface Daemon {
  process: ChildProcess;
  lines: string[];
  /** Resolves when the daemon has logged the end of this step. */
  reached(step: string): Promise<void>;
  ended: Promise<number | null>;
}

/** Makes the program kill itself the moment it has logged the end of a step, so that it does nothing after it. */
function dyingAt(step: string): string {
  const hook = `
    import { writeSync } from 'node:fs';
    process.stderr.write = (line) => {
      writeSync(2, line);
      if (!line.includes('"event":"start.step","step":"${step}"')) return true;
      process.kill(process.pid, 'SIGKILL');
      for (;;);
    };`;
  return `data:text/javascript,${encodeURIComponent(hook)}`;
}
const stepsIn = (lines: readonly string[]): string[] =>
  lines.flatMap((l) => /"event":"start\.step","step":"(\w+)"/.exec(l)?.[1] ?? []);

/** The real program, as Xinu Host starts it. */
async function daemon(t: TestContext, root: string, ...flags: string[]): Promise<Daemon> {
  const env = { ...process.env };
  delete env['NODE_TEST_CONTEXT'];
  const p = spawn(process.execPath, [...flags, MAIN, '--data', root, '--port', String(await freePort())], {
    env,
    stdio: ['ignore', 'ignore', 'pipe', 'pipe'],
  });
  new FakeHelper({ fixtures: {}, stream: p.stdio[3] as Duplex });
  killOnEnd(t, p);
  const lines: string[] = [];
  const waiting = new Map(STEPS.map((s) => [s, Promise.withResolvers<void>()]));
  createInterface(p.stderr as Readable).on('line', (l) => {
    lines.push(l);
    const step = /"event":"start\.step","step":"(\w+)"/.exec(l)?.[1];
    waiting.get(step ?? '')?.resolve();
  });
  const ended = once(p, 'close').then(() => p.exitCode);
  const early = ended.then(() => assert.fail(`the daemon ended early: ${lines.join('\n')}`));
  early.catch(() => undefined);
  const reached = (step: string): Promise<void> =>
    Promise.race([waiting.get(step)?.promise ?? assert.fail(step), early]);
  return { process: p, lines, reached, ended };
}

test('start.order: the program starts with its own list, refuses a second one, and stops when told', async (t) => {
  const root = tempRoot(t);
  const first = await daemon(t, root);
  await first.reached('work');
  const second = await daemon(t, root);
  // Xinu Host waits after 75 and does not count it as a fall.
  assert.equal(await second.ended, 75);
  assert.match(second.lines.join('\n'), /"event":"start\.failed","step":"restore","reason":"writer_taken"/);
  assert.match(second.lines.join('\n'), /stopped at the step restore\. another process holds the database/);
  first.process.kill('SIGTERM');
  assert.equal(await first.ended, 0);
  assert.ok(first.lines.some((l) => l.includes('stop.done')));
  assert.ok(!existsSync(join(root, 'xinu.db-wal')));

  chmodSync(join(root, 'blobs'), 0o755);
  const refused = await daemon(t, root);
  assert.equal(await refused.ended, 1);
  assert.match(refused.lines.join('\n'), /stopped at the step guard\. .*blobs has the mode 755/);
});

test('start.order: killed at each step, the next start does the same steps and ends in the same state', async (t) => {
  const root = tempRoot(t);
  for (const [i, step] of STEPS.entries()) {
    const d = await daemon(t, root, '--import', dyingAt(step));
    await d.ended;
    assert.equal(d.process.signalCode, 'SIGKILL', d.lines.join('\n'));
    assert.deepEqual(stepsIn(d.lines), STEPS.slice(0, i + 1));
  }
  const last = await daemon(t, root);
  await last.reached('work');
  assert.deepEqual(stepsIn(last.lines), STEPS);
  assert.equal(last.lines.filter((l) => l.includes('store.opened')).length, 1);
  last.process.kill('SIGINT');
  assert.equal(await last.ended, 0);
});

test('start.isolated: an error that nobody caught ends the program and is logged without its message', async (t) => {
  const canary = 'the words of the owner';
  const hook = `process.on('SIGUSR2', () => void Promise.reject(new RangeError('${canary}')))`;
  const d = await daemon(t, tempRoot(t), '--import', `data:text/javascript,${encodeURIComponent(hook)}`);
  await d.reached('work');
  d.process.kill('SIGUSR2');
  assert.equal(await d.ended, 1);
  const all = d.lines.join('\n');
  assert.ok(all.includes('RangeError') && !all.includes(canary), all);
});
