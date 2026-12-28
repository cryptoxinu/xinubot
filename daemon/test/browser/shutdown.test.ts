import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { chromium } from 'playwright-core';
import type { Proc } from '../../src/browser/chrome/system.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { tempRoot } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

async function opened(t: TestContext) {
  const app = join(tempRoot(t), 'Chrome.app');
  const executable = join(app, 'Contents', 'MacOS', 'Google Chrome');
  mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(executable, '');
  const pid = process.pid + 1;
  let ps: Proc[] = [];
  const order: string[] = [];
  const state = { ignoresTerm: false, wait: 'none' as 'none' | 'inspect' | 'signal' };
  const waiting = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const done = () => Promise.resolve();
  const d = await wholeDaemon(t, [], {
    browser: {
      app: () => app,
      system: {
        boot: () => Promise.resolve('boot'),
        version: () => Promise.resolve('1'),
        isSafe: () => Promise.resolve(true),
        isGenuine: () => Promise.resolve(true),
        async processesOf() {
          if (state.wait === 'inspect') {
            waiting.resolve();
            await resume.promise;
          }
          return ps;
        },
        socketsOf: () => Promise.resolve([]),
        footprint: () => Promise.resolve(0),
        async end(ours, signal, may = () => true) {
          if (state.wait === 'signal') {
            waiting.resolve();
            await resume.promise;
          }
          if (!may()) return;
          order.push(`${signal} ${ours.map((p) => p.pid).join()}`);
          if (!state.ignoresTerm || signal === 'SIGKILL') ps = [];
        },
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
  t.mock.method(chromium, 'launchPersistentContext', (profile: string, options: { args: string[] }) => {
    ps = [
      {
        pid,
        ppid: process.pid,
        pgid: pid,
        uid: process.getuid?.() ?? -1,
        startedAt: Math.floor(d.host.clock.now() / 1000),
        startedMicros: 42,
        executable,
        command: `${executable} ${options.args.join(' ')} --user-data-dir=${profile}`,
      },
    ];
    return Promise.resolve({
      on: () => undefined,
      addInitScript: done,
      pages: () => [page],
      newPage: () => Promise.resolve(page),
      close() {
        if (profile.endsWith('/personal')) {
          order.push('close');
          return new Promise<void>(() => undefined);
        }
        // The version check closes normally.
        ps = [];
        return done();
      },
    });
  });
  assert.equal(await d.host.need('browser'), 'ready');
  await d.host.port('signInBrowser').running.need('personal');
  const record = join(d.root, 'run', 'processes', `${pid}.json`);
  assert.ok(existsSync(record));
  return { d, pid, order, record, state, waiting, resume };
}

test('lifecycle.shutdown: a silent profile does not keep the daemon from ending its Chrome', async (t) => {
  const { d, pid, order, record } = await opened(t);
  await d.stop();
  assert.deepEqual(order, ['close', `SIGTERM ${pid}`]);
  assert.equal(existsSync(record), false);
  assert.deepEqual(
    d.lines.filter((l) => l.includes('stop.failed') && l.includes('browser')),
    [],
  );
});

/** Hold only the browser's turn still. The rest of the daemon shuts down on its own clock. */
async function turn(t: TestContext) {
  const x = await opened(t);
  const { host } = x.d;
  const browser = host.port('signInBrowser');
  const clock = new FakeClock(host.clock.now());
  t.mock.method(host.clock, 'now', () => clock.now());
  t.mock.method(host.clock, 'elapsed', () => clock.elapsed());
  t.mock.method(host.clock, 'setTimer', (ms: number, fn: () => void) => clock.setTimer(ms, fn));
  const tabs = t.mock.method(browser.tabs, 'endAll');
  const stop = async (): Promise<void> => {
    let result = 'waiting';
    void browser.stop(clock.now() + 900).then(
      () => (result = 'done'),
      () => (result = 'failed'),
    );
    await clock.advance(899);
    assert.equal(result, x.state.wait === 'none' ? 'done' : 'failed');
    assert.equal(tabs.mock.callCount(), 1);
    assert.deepEqual(clock.due, []);
  };
  return { ...x, browser, clock, stop };
}

test('lifecycle.shutdown: a silent profile leaves time to escalate and confirm exit before 900 ms', async (t) => {
  const { state, stop, order, pid, record } = await turn(t);
  state.ignoresTerm = true;
  try {
    await stop();
    assert.deepEqual(order, ['close', `SIGTERM ${pid}`, `SIGKILL ${pid}`]);
    assert.equal(existsSync(record), false);
  } finally {
    t.mock.restoreAll();
  }
});

for (const wait of ['inspect', 'signal'] as const) {
  test(`lifecycle.shutdown: bound an in-flight ${wait} and leave the record for restart`, async (t) => {
    const { browser, clock, state, stop, order, record, waiting, resume } = await turn(t);
    state.wait = wait;
    const closing = browser.running.close({ atOnce: true }).catch(() => 'failed');
    await waiting.promise;
    try {
      await stop();
      assert.equal(await closing, 'failed');
    } finally {
      resume.resolve();
      await clock.advance(30_000);
      t.mock.restoreAll();
    }
    assert.deepEqual(order, []);
    assert.ok(existsSync(record));
    assert.deepEqual(clock.due, []);
  });
}
