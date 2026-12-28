import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import type { Proc } from '../../src/browser/chrome/system.ts';
import { tempRoot } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

test('lifecycle.shutdown: a silent profile does not keep the daemon from ending its Chrome', async (t) => {
  const app = join(tempRoot(t), 'Chrome.app');
  const executable = join(app, 'Contents', 'MacOS', 'Google Chrome');
  mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(executable, '');
  const pid = process.pid + 1;
  let ps: Proc[] = [];
  const order: string[] = [];
  const done = () => Promise.resolve();
  const d = await wholeDaemon(t, [], {
    browser: {
      app: () => app,
      system: {
        boot: () => Promise.resolve('boot'),
        version: () => Promise.resolve('1'),
        isSafe: () => Promise.resolve(true),
        isGenuine: () => Promise.resolve(true),
        processesOf: () => Promise.resolve(ps),
        socketsOf: () => Promise.resolve([]),
        footprint: () => Promise.resolve(0),
        end(ours, signal) {
          order.push(`${signal} ${ours.map((p) => p.pid).join()}`);
          ps = [];
          return done();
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
  t.mock.method(
    chromium,
    'launchPersistentContext',
    (profile: string, options: { args: string[] }) => {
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
    },
  );
  assert.equal(await d.host.need('browser'), 'ready');
  await d.host.port('signInBrowser').running.need('personal');
  const record = join(d.root, 'run', 'processes', `${pid}.json`);
  assert.ok(existsSync(record));
  await d.stop();
  assert.deepEqual(order, ['close', `SIGTERM ${pid}`]);
  assert.equal(existsSync(record), false);
  assert.deepEqual(d.lines.filter((l) => l.includes('stop.failed') && l.includes('browser')), []);
});
