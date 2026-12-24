import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Chrome, ChromeStart } from '../../src/browser/chrome/chrome.ts';
import { MEMORY_LIMIT, Running } from '../../src/browser/running.ts';
import { FakeClock, settle } from '../support/fake-clock.ts';
import { codeIs } from '../support/temp-store.ts';

const MINUTE = 60_000;
const GB = 1024 ** 3;

/** The life of a browser without one. */
function lab(t: TestContext) {
  const profiles = mkdtempSync(join(tmpdir(), 'xinu-life-'));
  t.after(() => rmSync(profiles, { recursive: true, force: true }));
  const clock = new FakeClock();
  const s = {
    ...{ version: '159.0', safe: true, genuine: true, calm: true, inUse: true, memory: 0.4 * GB },
    ...{ answers: true, hangs: 0 },
  };
  const [log, open, told]: [string[], Set<string>, string[]] = [[], new Set(), []];
  const starts: ChromeStart[] = [];
  const running = new Running({
    ...{
      clock,
      profiles,
      downloads: join(profiles, 'd'),
      build: 'b1',
      app: () => '/Applications/Google Chrome.app',
    },
    system: {
      ...{ version: () => Promise.resolve(s.version), isSafe: () => Promise.resolve(s.safe) },
      ...{ isGenuine: () => Promise.resolve(s.genuine), boot: () => Promise.resolve('') },
      ...{ processesOf: () => Promise.resolve([]), footprint: () => Promise.resolve(0) },
      ...{ socketsOf: () => Promise.resolve([]), end: () => Promise.resolve() },
    },
    start(o) {
      const name = o.profile.slice(profiles.length + 1);
      log.push(`start ${name}`);
      open.add(name);
      starts.push(o);
      const chrome = {
        startedAt: clock.elapsed(),
        memory: () => Promise.resolve(s.memory),
        close: (how: { atOnce?: true } = {}) => {
          if (open.delete(name)) log.push(`${how.atOnce === true ? 'kill' : 'close'} ${name}`);
          return Promise.resolve();
        },
      };
      return Promise.resolve(chrome as unknown as Chrome);
    },
    tryOut: async () => {
      if (s.hangs-- > 0) await new Promise((resolve) => void clock.setTimer(40_000, () => resolve(null)));
      return s.answers;
    },
    refuses: () => false,
    ...{ inUse: () => s.inUse, isCalm: () => s.calm },
    lost: (why) => void log.push(`lost ${why}`),
    tell: (state, text) => void told.push(`${state} ${text}`.trim()),
  });
  return { clock, s, log, open, told, running, starts, profiles };
}

test('lifecycle.states: it starts at the first use, rests for two minutes and is gone', async (t) => {
  const x = lab(t);
  assert.deepEqual([x.running.state('work'), x.log], ['stopped', []]);
  await x.running.need('work');
  // The version is tried once, on a folder of its own that is gone again.
  assert.deepEqual(x.log, ['start .check-0', 'close .check-0', 'start work']);
  assert.deepEqual([x.running.state('work'), x.running.state('personal')], ['active', 'stopped']);
  await x.clock.advance(30 * MINUTE);
  assert.equal(x.running.state('work'), 'active');
  x.s.inUse = false;
  await x.running.emptied();
  assert.equal(x.running.state('work'), 'grace');
  await x.clock.advance(2 * MINUTE - 1000);
  assert.equal(x.running.state('work'), 'grace');
  await x.clock.advance(1000);
  assert.deepEqual([x.running.state('work'), x.open.size], ['stopped', 0]);
  await x.running.need('work');
  await x.running.need('personal');
  assert.deepEqual(x.log.slice(3), ['close work', 'start work', 'close work', 'start personal']);
  assert.deepEqual([...x.open], ['personal']);
});

test('lifecycle.restart_unrested: by size and by age, and only when nobody holds a tab', async (t) => {
  const x = lab(t);
  await x.running.need('work');
  x.s.memory = 0.6 * GB;
  await x.running.emptied();
  assert.equal(x.running.state('work'), 'active', 'somebody holds a tab');
  x.s.inUse = false;
  await x.running.emptied();
  assert.equal(x.running.state('work'), 'stopped');
  x.s.memory = 0.1 * GB;
  x.s.inUse = true;
  await x.running.need('work');
  await x.clock.advance(12 * 60 * MINUTE);
  assert.equal(x.running.state('work'), 'active');
  x.s.inUse = false;
  await x.running.emptied();
  assert.equal(x.running.state('work'), 'stopped');
});

test('watchdog.stop: too much memory stops it at once, and three times in an hour keep it off', async (t) => {
  const x = lab(t);
  for (let i = 0; i < 3; i++) {
    x.s.memory = 0.4 * GB;
    await x.running.need('work');
    x.s.memory = MEMORY_LIMIT + 1;
    await x.clock.advance(30_000);
    assert.deepEqual(x.log.slice(-2), ['lost memory', 'kill work']);
  }
  assert.match(x.told.at(-1) ?? '', /^critical .*three times/);
  await assert.rejects(x.running.need('work'), codeIs('tool_failed'));
  assert.notEqual(x.running.why, null);
  x.s.memory = 0.1 * GB;
  await x.clock.advance(60 * MINUTE);
  await x.running.need('work');
  assert.equal(x.told.at(-1), 'ok');
});

test('chrome.new_version: a wrong answer is off at once, a slow one later and only for a while', async (t) => {
  const x = lab(t);
  x.s.answers = false;
  await assert.rejects(x.running.need('work'), codeIs('tool_failed'));
  assert.deepEqual(x.log, ['start .check-0', 'close .check-0']);
  assert.equal(
    x.told.at(-1),
    'degraded Chrome updated to 159.0. The browser waits for an update of Xinu Host.',
  );
  x.s.answers = true;
  await assert.rejects(x.running.need('work'), codeIs('tool_failed'));
  assert.equal(x.log.length, 2, 'the same version is not tried again');
  x.s.version = '159.1';
  await x.running.need('work');
  await x.running.close();

  const y = lab(t);
  y.s.hangs = 2;
  y.s.calm = false;
  const slow = assert.rejects(y.running.need('work'), codeIs('tool_failed'));
  await y.clock.advance(5000);
  await y.clock.advance(30_000);
  await slow;
  assert.equal(
    y.told.at(-1),
    'degraded Chrome 159.0 was too slow to start. I try again when the computer is calmer.',
  );
  await y.clock.advance(10 * MINUTE);
  assert.ok(y.running.why !== null && y.open.size === 0);
  assert.deepEqual(readdirSync(y.profiles), []);
  y.s.calm = true;
  await y.clock.advance(MINUTE);
  assert.deepEqual([y.told.at(-1), y.running.why], ['ok', null]);
  await y.running.need('work');
});

test('chrome.launch_checks, chrome.owner: a foreign app is not started, and a crash is told', async (t) => {
  for (const what of ['safe', 'genuine'] as const) {
    const x = lab(t);
    x.s[what] = false;
    await assert.rejects(x.running.need('work'), codeIs('tool_failed'));
    assert.deepEqual([x.log, x.told.length], [[], 1]);
    assert.match(x.told[0] ?? '', /^critical/);
  }
  const x = lab(t);
  await x.running.need('work');
  x.starts.at(-1)?.onGone();
  await settle();
  assert.deepEqual([x.log.at(-1), x.running.state('work')], ['lost crash', 'stopped']);
});
