import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Chrome, ChromeStart } from '../../src/browser/chrome/chrome.ts';
import type { Proc } from '../../src/browser/chrome/system.ts';
import { MEMORY_LIMIT, MOST_WAIT_MS, Running, STUCK, STUCK_MS } from '../../src/browser/running.ts';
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
    ...{ answers: true, hangs: 0, startMs: 0 },
    /** The most that were open at one time. */
    most: 0,
    /** What the next starts fail with, one after the other. */
    fails: [] as string[],
    /** The next start hangs until this resolves. */
    stuck: null as Promise<void> | null,
    /** What runs on every folder, and the numbers of those that somebody ended. */
    left: [] as Proc[],
    ended: [] as number[],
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
      ...{ processesOf: () => Promise.resolve([...s.left]), footprint: () => Promise.resolve(0) },
      socketsOf: () => Promise.resolve([]),
      end: (ps) => {
        s.ended.push(...ps.map((p) => p.pid));
        s.left = s.left.filter((p) => !ps.some((x) => x.pid === p.pid));
        return Promise.resolve();
      },
    },
    async start(o) {
      const name = o.profile.slice(profiles.length + 1);
      const why = s.fails.shift();
      if (why !== undefined) throw new Error(why);
      log.push(`start ${name}`);
      if (s.startMs > 0) await new Promise((resolve) => void clock.setTimer(s.startMs, () => resolve(null)));
      const { stuck } = s;
      s.stuck = null;
      await stuck;
      open.add(name);
      s.most = Math.max(s.most, open.size);
      mkdirSync(o.profile, { recursive: true });
      starts.push(o);
      const chrome = {
        startedAt: clock.elapsed(),
        memory: () => Promise.resolve(s.memory),
        close: (how: { atOnce?: true } = {}) => {
          if (open.delete(name)) log.push(`${how.atOnce === true ? 'kill' : 'close'} ${name}`);
          return Promise.resolve();
        },
      };
      return chrome as unknown as Chrome;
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

test('chrome.new_version: an update that answers well brings the browser back without a restart', async (t) => {
  const x = lab(t);
  x.s.answers = false;
  await assert.rejects(x.running.need('work'), codeIs('tool_failed'));
  x.s.answers = true;
  assert.match((await x.running.whyNow()) ?? '', /updated to 159\.0/);
  // Whoever asks for a tab finds the new one at once.
  x.s.version = '159.1';
  assert.equal(await x.running.whyNow(), null);
  await x.running.need('work');
  assert.equal(x.told.at(-1), 'ok');

  // And when nobody asks, the word to the owner ends by itself.
  const y = lab(t);
  y.s.answers = false;
  await assert.rejects(y.running.need('work'), codeIs('tool_failed'));
  await y.clock.advance(30 * MINUTE);
  assert.match(y.running.why ?? '', /updated to 159\.0/);
  y.s.version = '159.1';
  await y.clock.advance(15 * MINUTE);
  assert.deepEqual([y.running.why, y.told.at(-1), y.log.length], [null, 'ok', 2]);
});

test('chrome.one_at_a_time: a version check that is too slow is ended before the next one starts', async (t) => {
  const x = lab(t);
  x.s.hangs = 2;
  x.s.calm = false;
  const slow = assert.rejects(x.running.need('work'), codeIs('tool_failed'));
  await x.clock.advance(5000);
  assert.deepEqual([...x.open], ['.check-1']);
  await x.clock.advance(30_000);
  await slow;
  // Neither of the two has answered yet, and nothing is left of them.
  assert.deepEqual([x.s.most, x.open.size, readdirSync(x.profiles)], [1, 0, []], x.log.join());
  await x.running.close({ atOnce: true });
  assert.equal(x.open.size, 0);

  // One that is not even there when its time is over is closed when it comes, and the next one waits for that.
  const y = lab(t);
  y.s.startMs = 8000;
  const job = y.running.need('work');
  await y.clock.advance(7000);
  assert.deepEqual(y.log, ['start .check-0']);
  await y.clock.advance(30_000);
  await job;
  assert.deepEqual([y.s.most, [...y.open], readdirSync(y.profiles)], [1, ['work'], ['work']], y.log.join());
});

test('chrome.new_version: a start that fails says nothing of the version, and is tried again by itself', async (t) => {
  for (const why of ['/bin/ps gave no answer', 'ENOSPC: no space left on device', 'no way out']) {
    const x = lab(t);
    x.s.fails = [why, why];
    x.s.calm = false;
    await assert.rejects(x.running.need('work'), codeIs('tool_failed'), why);
    assert.equal(
      x.told.at(-1),
      'degraded Chrome 159.0 could not be started. I try again when the computer is calmer.',
    );
    assert.deepEqual(readdirSync(x.profiles), [], 'no mark that outlives this');
    x.s.calm = true;
    await x.clock.advance(MINUTE);
    assert.deepEqual([x.told.at(-1), x.running.why], ['ok', null]);
    await x.running.need('work');
    await x.running.close();
  }
  // One that fails once and answers the second time is not even spoken of.
  const y = lab(t);
  y.s.fails = ['/bin/ps gave no answer'];
  await y.running.need('work');
  assert.deepEqual(y.told, ['ok']);
});

test('lifecycle.pause_in_start: what was starting is closed too, and the close waits for it', async (t) => {
  for (const at of [1000, 5000]) {
    const x = lab(t);
    x.s.startMs = 3000;
    const job = assert.rejects(x.running.need('work'), codeIs('tool_failed'));
    await x.clock.advance(at);
    let isClosed = false;
    const closing = x.running.close({ atOnce: true }).then(() => (isClosed = true));
    await settle();
    assert.equal(isClosed, false, 'something of it is still there');
    await x.clock.advance(6000);
    await Promise.all([job, closing]);
    assert.deepEqual([x.open.size, x.running.state('work'), x.told], [0, 'stopped', []], x.log.join());
    // Afterwards it works again.
    x.s.startMs = 0;
    await x.running.need('work');
    assert.deepEqual([...x.open], ['work']);
  }
  // A profile is not deleted under a browser that is starting.
  const y = lab(t);
  await y.running.need('personal');
  y.s.startMs = 3000;
  const job = assert.rejects(y.running.need('work'), codeIs('tool_failed'));
  await y.clock.advance(1000);
  const cleared = y.running.clear('work').then(() => y.open.size);
  await y.clock.advance(6000);
  assert.equal(await cleared, 0);
  await job;
});

test('chrome.late_start: until a start has really ended no other one begins, and no profile is cleared', async (t) => {
  const x = lab(t);
  await x.running.need('personal');
  x.s.startMs = MOST_WAIT_MS + MINUTE;
  const first = assert.rejects(x.running.need('work'), codeIs('tool_failed'));
  await x.clock.advance(MOST_WAIT_MS);
  await first;
  x.s.startMs = 0;
  x.log.length = 0;
  const others = [x.running.need('work'), x.running.need('work')];
  const cleared = assert.rejects(x.running.clear('work'), codeIs('conflict'));
  await x.clock.advance(MINUTE - 1);
  await cleared;
  assert.deepEqual(x.log, [], 'the next one waits');
  await x.clock.advance(1);
  const [a, b] = await Promise.all(others);
  assert.ok(a === b);
  assert.deepEqual([x.log, [...x.open], x.s.most], [['close work', 'start work'], ['work'], 1]);
});

test('chrome.stuck_start: what a start that never ends has left is ended by its number, and the browser works again', async (t) => {
  const x = lab(t);
  const late = Promise.withResolvers<void>();
  x.s.stuck = late.promise;
  const first = assert.rejects(x.running.need('work'), codeIs('tool_failed'));
  await x.clock.advance(1000);
  const mine = { pid: 71, ppid: 1, startedAt: Math.floor(x.clock.now() / 1000), command: 'chrome' };
  x.s.left = [mine, { ...mine, pid: 72, ppid: 71 }];
  await x.clock.advance(MOST_WAIT_MS);
  await first;
  await x.clock.advance(STUCK_MS - 2000);
  assert.deepEqual(x.s.ended, [], 'it has its time to end by itself');
  await x.clock.advance(2000);
  assert.deepEqual([x.s.ended, x.running.why, x.told], [[71, 72], null, []]);
  await x.running.need('work');
  assert.deepEqual([...x.open], ['work']);
  const { length } = x.log;
  late.resolve();
  await settle();
  assert.equal(x.starts.at(-1)?.letGo?.aborted, true, 'the late one may touch nothing');
  assert.deepEqual([x.running.state('work'), readdirSync(x.profiles)], ['active', ['.check-0', 'work']]);
  assert.ok(!x.log.slice(length).some((l) => l.endsWith(' work')), x.log.join());
});

test('chrome.stuck_start: one that nobody can end is told in plain words, and no process of another is ended', async (t) => {
  const x = lab(t);
  const late = Promise.withResolvers<void>();
  x.s.stuck = late.promise;
  const older = { pid: 70, ppid: 1, startedAt: x.clock.now() / 1000 - 3600, command: 'chrome' };
  x.s.left = [older, { ...older, pid: 71, startedAt: x.clock.now() / 1000 }];
  const first = assert.rejects(x.running.need('work'), codeIs('tool_failed'));
  await x.clock.advance(MOST_WAIT_MS);
  await first;
  assert.deepEqual([x.running.why, x.told], [null, []]);
  await x.clock.advance(STUCK_MS);
  // The page of health, and what the bot is answered.
  assert.deepEqual([x.told, await x.running.whyNow()], [[`critical ${STUCK}`], STUCK]);
  assert.match(STUCK, /Restart Xinu Bot/);
  await x.clock.advance(3 * STUCK_MS);
  assert.deepEqual([x.s.ended, x.told.length], [[], 1], 'said once');
  // It ends after all, and then nobody has to do anything.
  late.resolve();
  await settle();
  assert.deepEqual([x.running.why, x.told.at(-1)], [null, 'ok']);
  x.s.left = [];
  await x.running.need('work');
  assert.deepEqual([...x.open], ['work']);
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
