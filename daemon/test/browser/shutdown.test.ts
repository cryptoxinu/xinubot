import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { chromium } from 'playwright-core';
import { ChromeGroup } from '../../src/browser/chrome/group.ts';
import { hasNoWorkers } from '../../src/browser/chrome/no-workers.ts';
import type { Proc } from '../../src/browser/chrome/system.ts';
import { systemClock } from '../../src/clock.ts';
import { tempRoot } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

/** Stands for a Chrome with a helper: neither of them minds a polite signal, and nothing in them ends by itself. */
const DEAF = `
process.on('SIGTERM', () => undefined);
if (process.argv.includes('--helper')) process.stdout.write('ready');
else require('node:child_process')
  .spawn(process.execPath, ['-e', process.env.DEAF, '--', '--helper'], { stdio: ['ignore', 'inherit', 'ignore'] });
setInterval(() => undefined, 1000);
`;
/** As the library begins one: the first of a group of its own. Resolves when both are there and deaf. */
async function begin(args: readonly string[]): Promise<number> {
  const child = spawn(process.execPath, ['-e', DEAF, '--', ...args], {
    ...{ detached: true, env: { ...process.env, DEAF }, stdio: ['ignore', 'pipe', 'ignore'] },
  });
  const pid = child.pid ?? 0;
  assert.ok(pid > 1);
  await new Promise((resolve) => child.stdout?.once('data', resolve));
  return pid;
}
/** A test that fails leaves none of them either. */
const clear = (pid: number): void => {
  if (pid > 1 && isThere(pid)) process.kill(-pid, 'SIGKILL');
};
/** Whether anybody is left in the group. */
function isThere(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}
const never = <T>(): Promise<T> => new Promise<T>(() => undefined);
const done = (): Promise<void> => Promise.resolve();

/** A daemon whose browser is a group of real processes. Its library never says that a profile is closed. */
async function opened(t: TestContext, o: { hangs?: true } = {}) {
  const app = join(tempRoot(t), 'Chrome.app');
  const executable = join(app, 'Contents', 'MacOS', 'Google Chrome');
  mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(executable, '');
  const state = { ps: [] as Proc[], isSilent: false, pid: 0, made: [] as object[] };
  // Before the daemon's own end, for after an end that fails no other one is asked.
  t.after(() => clear(state.pid));
  const born = Promise.withResolvers<void>();
  const d = await wholeDaemon(t, [], {
    browser: {
      app: () => app,
      system: {
        boot: () => Promise.resolve('boot'),
        version: () => Promise.resolve('1'),
        isSafe: () => Promise.resolve(true),
        isGenuine: () => Promise.resolve(true),
        processesOf: () => (state.isSilent ? never() : Promise.resolve(state.ps)),
        socketsOf: () => Promise.resolve([]),
        footprint: () => Promise.resolve(0),
        end: () => (state.isSilent ? never() : done()),
      },
    },
  });
  const cdp = { on: () => undefined, send: done, detach: done };
  const page = {
    context: () => ({ newCDPSession: () => Promise.resolve(cdp) }),
    goto: () => Promise.resolve({ status: () => 200 }),
    setContent: done,
    ariaSnapshot: () => Promise.resolve('button "Ready" [ref=e1]'),
    title: () => Promise.resolve('Check'),
    close: done,
  };
  t.mock.method(chromium, 'launchPersistentContext', async (profile: string, made: { args: string[] }) => {
    const args = [...made.args, `--user-data-dir=${profile}`];
    const isChecked = !profile.endsWith('/personal');
    const pid = isChecked ? process.pid + 1 : await begin(args);
    state.ps = [
      {
        ...{ pid, ppid: process.pid, pgid: pid, uid: process.getuid?.() ?? -1 },
        ...{ startedAt: Math.floor(d.host.clock.now() / 1000), startedMicros: 42, executable },
        command: `${executable} ${args.join(' ')}`,
      },
    ];
    if (!isChecked) {
      state.pid = pid;
      born.resolve();
      if (o.hangs === true) return never();
    }
    return {
      on: () => undefined,
      addInitScript: done,
      serviceWorkers: () => [],
      browser: () => ({
        newContext: (how: object) => {
          state.made.push(how);
          const newPage = () => Promise.resolve(page);
          return Promise.resolve({ addInitScript: done, newPage, close: done, serviceWorkers: () => [] });
        },
      }),
      pages: () => [page],
      newPage: () => Promise.resolve(page),
      close() {
        if (!isChecked) return never();
        // The check of the version closes as it should.
        state.ps = [];
        return done();
      },
    };
  });
  assert.equal(await d.host.need('browser'), 'ready');
  const need = d.host.port('signInBrowser').running.need('personal');
  need.catch(() => undefined);
  await Promise.race([need, born.promise]);
  if (o.hangs !== true) await need;
  const record = join(d.root, 'run', 'processes', `${state.pid}.json`);
  return { d, state, record };
}
const failures = (lines: readonly string[]): string[] =>
  lines.filter((l) => l.includes('stop.failed') && l.includes('browser'));

test('code-stays: a page without an account opens where no worker of a site can begin, and the signed-in profile is no such place', async (t) => {
  const { d, state } = await opened(t);
  const chrome = d.host.port('signInBrowser').running.chrome ?? assert.fail('there is no browser');
  const own = await chrome.publicFor('run_1');
  assert.deepEqual(
    state.made.map((how) => (how as { serviceWorkers?: string }).serviceWorkers),
    ['block'],
  );
  assert.deepEqual([hasNoWorkers(own), hasNoWorkers(chrome.profile)], [true, false]);
  await d.stop();
});

test('lifecycle.shutdown: neither a page nor a deaf Chrome keeps the daemon from ending all of it', async (t) => {
  const { d, state, record } = await opened(t);
  assert.ok(existsSync(record));
  assert.ok(isThere(state.pid));
  await d.stop();
  assert.equal(isThere(state.pid), false, 'a process of the browser is left');
  assert.equal(existsSync(record), false);
  assert.deepEqual(failures(d.lines), []);
});

test('lifecycle.shutdown: a Mac that no longer says which processes there are leaves no Chrome behind', async (t) => {
  const { d, state, record } = await opened(t);
  state.isSilent = true;
  await d.stop();
  assert.equal(isThere(state.pid), false, 'a process of the browser is left');
  assert.equal(existsSync(record), false);
  assert.deepEqual(failures(d.lines), []);
});

test('lifecycle.shutdown: a Chrome that is only starting ends too, though the library never answers', async (t) => {
  const { d, state } = await opened(t, { hangs: true });
  state.isSilent = true;
  assert.ok(isThere(state.pid));
  await d.stop();
  assert.equal(isThere(state.pid), false, 'a process of the browser is left');
  assert.deepEqual(failures(d.lines), []);
});

test('lifecycle.shutdown: one that is born after the order to end ends at its birth, and no other child does', async (t) => {
  const [mine, other] = [new ChromeGroup('--xinu-launch=mine'), new ChromeGroup('--xinu-launch=other')];
  t.after(() => {
    mine.forget();
    other.forget();
  });
  mine.end();
  const stands = await begin(['--xinu-launch=other']);
  t.after(() => clear(stands));
  const child = spawn(
    process.execPath,
    ['-e', 'setInterval(() => undefined, 1000)', '--', '--xinu-launch=mine'],
    {
      ...{ detached: true, stdio: 'ignore' },
    },
  );
  t.after(() => child.kill('SIGKILL'));
  const signal = await new Promise((resolve) => child.once('exit', (_code, by) => resolve(by)));
  assert.equal(signal, 'SIGKILL');
  assert.ok(mine.isOver);
  assert.ok(isThere(stands), 'a child of another launch was ended');
  assert.equal(other.isOver, false);
  other.end();
  const end = systemClock.elapsed() + 10_000;
  while (!other.isOver && systemClock.elapsed() < end)
    await new Promise<void>((resolve) => void systemClock.setTimer(10, resolve));
  assert.equal(isThere(stands), false);
});
