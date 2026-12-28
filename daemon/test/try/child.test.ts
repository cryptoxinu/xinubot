import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { TryChild, wayIn } from '../../src/try/child.ts';
import { TryFolder } from '../../src/try/folder.ts';
import { until } from '../support/model-lab.ts';
import { onEnd } from '../support/on-end.ts';
import { tempRoot } from '../support/temp-store.ts';

const support = join(import.meta.dirname, '..', 'support');

/** What is started in a try-out without its sandbox, in which nothing starts a program. */
async function withOther(
  t: TestContext,
): Promise<{ folder: TryFolder; child: TryChild; own: number; other: number }> {
  const folder = new TryFolder(tempRoot(t));
  const data = realpathSync(await folder.begin('0a1b2c3d'));
  writeFileSync(wayIn(folder.door), 'of the last one');
  const child = new TryChild({
    ...{ data, door: folder.door, key: 'ab12', version: '1.0.0', clock: systemClock },
    program: { main: join(support, 'try-forks.ts'), folder: support, bare: true },
  });
  onEnd(t, () => child.end());
  await until('it has started one', () => existsSync(join(data, 'pid')));
  const other = Number(readFileSync(join(data, 'pid'), 'utf8'));
  let own = 0;
  child.isLast((pid) => (own = pid), 0);
  assert.ok(runs(other) && runs(own));
  return { folder, child, own, other };
}
/** One that has ended and is only waiting to be cleared away does not run. */
const runs = (pid: number): boolean => {
  try {
    return !/^\s*Z/.test(execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }));
  } catch {
    return false;
  }
};

test('try.child: with its end nothing runs any more that it has started', async (t) => {
  const { child, own, other } = await withOther(t);
  await child.end();
  assert.deepEqual([runs(own), runs(other)], [false, false]);
  // A second end finds nobody, and does nothing.
  await child.end();
});

test('try.child: when it falls by itself, what it had started goes too', async (t) => {
  const { child, own, other } = await withOther(t);
  process.kill(own, 'SIGKILL');
  await child.ended;
  await until('nobody is left', () => !runs(other));
});

test('try.child: the socket of the last one is away before the next begins, which could not remove it', async (t) => {
  const { folder } = await withOther(t);
  assert.ok(!existsSync(wayIn(folder.door)));
});
