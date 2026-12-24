import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { text } from 'node:stream/consumers';
import { type TestContext, test } from 'node:test';
import { type DataDir, openDataDir } from '../../src/store/datadir.ts';
import { emptyTemp } from '../../src/store/temp.ts';
import { killOnEnd } from '../support/on-end.ts';
import { type TempStore, tempStore } from '../support/temp-store.ts';

const CHILD = join(import.meta.dirname, '..', 'support', 'child.ts');
const run = (t: TestContext, s: TempStore, args: string[], env: NodeJS.ProcessEnv = {}) => {
  const all: NodeJS.ProcessEnv = { ...process.env, ...env };
  delete all['NODE_TEST_CONTEXT'];
  const p = spawn(process.execPath, [CHILD, s.dir.root, ...args], {
    env: all,
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  killOnEnd(t, p);
  return p;
};
const HOUR = 60 * 60_000;

/** What the last daemon left: a file, a folder that lets nobody in, and a link to a file that is not its own. */
function leftovers(dir: DataDir): string {
  const outside = join(dir.root, 'workspaces', 'kept.txt');
  writeFileSync(outside, 'kept');
  writeFileSync(join(dir.temp, 'etilqs_1'), 'x');
  mkdirSync(join(dir.temp, 'job', 'deep'), { recursive: true });
  writeFileSync(join(dir.temp, 'job', 'deep', 'page.html'), 'x');
  chmodSync(join(dir.temp, 'job', 'deep'), 0o000);
  symlinkSync(outside, join(dir.temp, 'link'));
  symlinkSync(join(dir.root, 'workspaces'), join(dir.temp, 'job', 'folder'));
  return outside;
}

test('datadir.temp: the folder is there, private, and emptied whatever is in it, without following a link', async (t) => {
  const s = tempStore(t);
  assert.equal(statSync(s.dir.temp).mode & 0o777, 0o700);
  const outside = leftovers(s.dir);
  await emptyTemp(s.dir, { log: s.log });
  assert.deepEqual(readdirSync(s.dir.temp), []);
  assert.ok(existsSync(outside));
  assert.equal(statSync(s.dir.temp).mode & 0o777, 0o700);
  // The next start finds nothing wrong with it.
  openDataDir(s.dir.root);
});

test('datadir.temp: while the daemon runs only what nobody has touched for long goes', async (t) => {
  const s = tempStore(t);
  const now = Date.now();
  const later = new Date(now + 2 * HOUR);
  for (const name of ['old', 'used']) writeFileSync(join(s.dir.temp, name), 'x');
  for (const name of ['old-job', 'used-job']) {
    mkdirSync(join(s.dir.temp, name));
    writeFileSync(join(s.dir.temp, name, 'part'), 'x');
  }
  for (const name of ['used', join('used-job', 'part')]) utimesSync(join(s.dir.temp, name), later, later);
  await emptyTemp(s.dir, { log: s.log, before: now + HOUR });
  assert.deepEqual(readdirSync(s.dir.temp).sort(), ['used', 'used-job']);
});

test('datadir.temp: SQLite puts its own files there, and none into the folder of the system', async (t) => {
  const s = tempStore(t);
  s.thread();
  s.close();
  const system = join(s.dir.root, 'home');
  const long = new Date('2001-01-01');
  for (const path of [system, s.dir.temp]) utimesSync(path, long, long);
  const p = run(t, s, ['spill'], { TMPDIR: system, SQLITE_TMPDIR: system });
  const [held] = await Promise.all([text(p.stdout), once(p, 'close')]);
  assert.equal(p.exitCode, 0);
  // It takes a file away at once, so only the time of the folder tells of it, and on Linux what the process holds open.
  const isUsed = (path: string): boolean =>
    lstatSync(path).mtimeMs !== long.getTime() || held.includes(`${path}/`);
  assert.deepEqual([isUsed(system), isUsed(s.dir.temp)], [false, true], held);
});

test('store.second_writer: of several that start in the same moment exactly one gets the lock', async (t) => {
  const s = tempStore(t);
  s.close();
  const racers = Array.from({ length: 4 }, () => {
    const p = run(t, s, ['race']);
    return { p, lines: createInterface(p.stdout)[Symbol.asyncIterator]() };
  });
  const answers = async (): Promise<string[]> =>
    (await Promise.all(racers.map((r) => r.lines.next()))).map((l) => String(l.value));
  const tell = (line: string): void => racers.forEach((r) => void r.p.stdin.write(`${line}\n`));
  assert.deepEqual(await answers(), ['ready', 'ready', 'ready', 'ready']);
  for (let round = 0; round < 100; round++) {
    tell(String(Date.now() + 5));
    assert.deepEqual((await answers()).sort(), ['refused', 'refused', 'refused', 'taken'], `round ${round}`);
    tell('release');
    assert.deepEqual(await answers(), ['free', 'free', 'free', 'free']);
  }
});
