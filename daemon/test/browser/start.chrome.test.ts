import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { type Chrome, WHOLE_START_MS } from '../../src/browser/chrome/chrome.ts';
import { DROPPED, OURS } from '../../src/browser/chrome/flags.ts';
import { macBrowserSystem, processesIn } from '../../src/browser/chrome/system.ts';
import { MOST_WAIT_MS, Running, STUCK, STUCK_MS } from '../../src/browser/running.ts';
import { systemClock, withDeadline } from '../../src/clock.ts';
import { XinuError } from '../../src/errors.ts';
import type { Clock } from '../../src/ports.ts';
import { CHROME_APP, type ChromeLab, chromeLab, noChrome } from '../support/chrome-lab.ts';
import { until } from '../support/engine-start.ts';
import { settle } from '../support/fake-clock.ts';
import { page } from '../support/fixture-web.ts';
import { codeIs, tempStore } from '../support/temp-store.ts';

const skip = noChrome;

test(
  'chrome.command_line, chrome.no_evasion, proxy.primed: one start, seen from outside',
  { skip },
  async (t) => {
    const x = await chromeLab(t);
    x.web.set('/', { body: page('Shop', 'Open all day') });
    const c = await x.start();
    for (const flag of OURS) assert.ok(c.commandLine.includes(flag), flag);
    for (const flag of DROPPED) assert.ok(!`${c.commandLine} `.includes(`${flag} `), flag);
    const last = c.commandLine.lastIndexOf('--disable-features=');
    assert.ok(
      c.commandLine.slice(last).startsWith(OURS.find((f) => f.startsWith('--disable-features=')) ?? '-'),
    );
    assert.ok(!/remote-debugging-port|no-sandbox/.test(c.commandLine));
    assert.ok(c.commandLine.includes('--remote-debugging-pipe'));

    const [record = ''] = readdirSync(x.parts.records);
    const main = (await c.processes()).find((p) => !p.command.includes('--type='));
    const said = JSON.parse(readFileSync(join(x.parts.records, record), 'utf8')) as Record<string, unknown>;
    assert.deepEqual(
      [said['pid'], said['startedAt'], said['role'], said['group']],
      [main?.pid, main?.startedAt, 'browser', true],
    );
    assert.equal(statSync(join(x.folder, 'work')).mode & 0o777, 0o700);

    const site = x.web.url('shop.example.com', '/');
    const tab = await c.profile.newPage();
    assert.equal((await tab.goto(site))?.status(), 200);
    assert.equal(await tab.evaluate('navigator.webdriver'), true);
    assert.equal(await tab.evaluate('devicePixelRatio'), 1);
    const empty = await (await c.publicFor('run_1')).newPage();
    assert.equal((await empty.goto(site))?.status(), 200);

    // The part of Chrome that knew the credential dies; the way is opened again without a new start.
    const net = (await c.processes()).find((p) => p.command.includes('network.mojom.NetworkService'));
    assert.ok(net !== undefined);
    await macBrowserSystem.end([net], 'SIGKILL');
    await assert.rejects(tab.goto(`${site}?again`).then((r) => assert.equal(r?.status(), 200)));
    await c.reopenWay(c.profile);
    assert.equal((await tab.goto(`${site}?again`))?.status(), 200);

    await c.close();
    assert.deepEqual(
      [await macBrowserSystem.processesOf(join(x.folder, 'work')), x.way.listening],
      [[], false],
    );
    assert.deepEqual(readdirSync(x.parts.records), []);
  },
);

test(
  'a Mac that does not say which processes there are is asked again, and none is left',
  { skip },
  async (t) => {
    let silent = 0;
    const x = await chromeLab(t, {
      system: {
        processesOf: (profile) =>
          silent-- > 0
            ? Promise.reject(new Error('/bin/ps gave no answer'))
            : macBrowserSystem.processesOf(profile),
      },
    });
    const c = await x.start();
    // It hangs: nothing but a signal ends it.
    for (const p of await c.processes()) process.kill(p.pid, 'SIGSTOP');
    silent = 2;
    await c.close();
    assert.deepEqual(await macBrowserSystem.processesOf(join(x.folder, 'work')), []);
  },
);

/** What decides when this Chrome starts and ends. Its check of the version is passed without one. */
function runningOn(x: ChromeLab, clock: Clock): { running: Running; starts: string[] } {
  const starts: string[] = [];
  const checked = { close: () => Promise.resolve() } as unknown as Chrome;
  const yes = (): Promise<boolean> => Promise.resolve(true);
  const running = new Running({
    ...{ clock, profiles: x.folder, downloads: join(x.folder, 'downloads'), build: 'b1' },
    app: () => CHROME_APP ?? '/Applications/Google Chrome.app',
    system: { ...x.parts.system, version: () => Promise.resolve('1'), isSafe: yes, isGenuine: yes },
    start(o) {
      if (o.profile.includes('.check-')) return Promise.resolve(checked);
      starts.push(o.profile);
      return x.start(o);
    },
    ...{ tryOut: yes, refuses: () => false, inUse: () => true, isCalm: () => true },
    ...{ lost: () => undefined, tell: () => undefined },
  });
  return { running, starts };
}

test('chrome.start_ends: a Mac that never says which processes there are holds nobody for ever', async (t) => {
  const { clock } = tempStore(t);
  const never = (): Promise<never> => new Promise(() => undefined);
  const x = await chromeLab(t, { clock, system: { processesOf: never } });
  const { running, starts } = runningOn(x, clock);
  // The second one waits for the first, which never ends, and is held no longer than that one.
  for (const which of ['the first', 'the second']) {
    let why = '';
    const asked = running
      .need('work')
      .catch((e: unknown) => (why = e instanceof XinuError ? e.code : 'another'));
    await clock.advance(WHOLE_START_MS);
    assert.equal(why, '', `${which} is told to end first`);
    await clock.advance(MOST_WAIT_MS - WHOLE_START_MS);
    await asked;
    assert.equal(why, 'tool_failed', which);
  }
  assert.equal(starts.length, 1);
  // The Mac does not say either whether something of it is left, so the browser stays off, and that is said.
  assert.equal(running.why, STUCK);
  const closing = assert.rejects(running.close(), codeIs('conflict'));
  await clock.advance(30_000);
  await closing;
});

test(
  'chrome.late_start: a start that ends long after its time does not take the next Chrome with it',
  { skip },
  async (t) => {
    /** The times of a whole start are the test's; everything else takes as long as it takes. */
    const long = new Set<{ ms: number; fn: () => void }>();
    const clock: Clock = {
      now: () => systemClock.now(),
      elapsed: () => systemClock.elapsed(),
      setTimer: (ms, fn) => {
        if (ms < WHOLE_START_MS) return systemClock.setTimer(ms, fn);
        const one = { ms, fn };
        long.add(one);
        return { cancel: () => void long.delete(one) };
      },
    };
    const pass = (isIt: (ms: number) => boolean): void => {
      const [one] = [...long].filter(({ ms }) => isIt(ms));
      assert.ok(one !== undefined);
      long.delete(one);
      one.fn();
    };
    const stuck = Promise.withResolvers<void>();
    let [asked, answered, isGone, isUp] = [0, 0, false, false];
    const ended: number[] = [];
    const x = await chromeLab(t, {
      clock,
      system: {
        processesOf: async (profile) => {
          // The Mac does not answer when the first Chrome is there, and does so only much later.
          if (++asked === 2) {
            await stuck.promise;
            throw new Error('/bin/ps gave no answer');
          }
          const all = await macBrowserSystem.processesOf(profile);
          answered += 1;
          isGone = asked > 2 && all.length === 0;
          return all;
        },
        end: (ps, signal) => {
          if (isUp) ended.push(...ps.map((p) => p.pid));
          return macBrowserSystem.end(ps, signal);
        },
      },
    });
    const { running, starts } = runningOn(x, clock);
    const first = assert.rejects(running.need('work'), codeIs('tool_failed'));
    await until('the first one hangs', () => asked === 2);
    pass((ms) => ms === WHOLE_START_MS);
    pass((ms) => ms > WHOLE_START_MS);
    await first;
    // The order to end is done with its work, so from here on only the late end itself can do harm.
    while (!isGone) await new Promise<void>((ok) => void systemClock.setTimer(5, ok));

    const second = running.need('work').then((c) => {
      isUp = true;
      return c;
    });
    await settle();
    // Did it not wait, it is let come up, so that the late end of the first one finds it.
    const hasWaited = starts.length === 1;
    if (!hasWaited) await second;
    const before = answered;
    stuck.resolve();
    const c = await second;
    await until('the first one has looked for what to end', () => answered > before);
    await settle();
    assert.deepEqual(ended, [], 'nothing of the second one was told to end');
    assert.equal(await (await c.blank()).evaluate('1 + 1'), 2);
    assert.equal(hasWaited, true);
    await running.close();
  },
);

test(
  'chrome.ended_in_start: nothing that ends one Chrome goes on when the next may start',
  { skip },
  async (t) => {
    const stop = new AbortController();
    let looks = 0;
    let isSlow = false;
    const x = await chromeLab(t, {
      system: {
        processesOf: async (profile) => {
          looks++;
          try {
            // The first look after the order to stop is the slowest, as on a Mac that is full of other work.
            if (isSlow) {
              isSlow = false;
              await new Promise<void>((ok) => void systemClock.setTimer(3000, ok));
            }
            return await macBrowserSystem.processesOf(profile);
          } finally {
            looks--;
          }
        },
      },
    });
    const starting = x.start({ signal: stop.signal }).then(
      () => 'open',
      () => 'ended',
    );
    let isOver = false;
    void starting.then(() => (isOver = true));
    while (!isOver && (await macBrowserSystem.processesOf(join(x.folder, 'work'))).length === 0)
      await new Promise<void>((ok) => void systemClock.setTimer(5, ok));
    assert.equal(isOver, false, 'it failed before there was a process');
    isSlow = true;
    stop.abort(new Error('a pause'));
    assert.equal(await starting, 'ended');
    assert.equal(looks, 0, 'somebody still looks for what to end');
    await (await x.start()).close();
  },
);

test('chrome.told_to_end: the two minutes run from the moment at which Chrome itself is told to end', async (t) => {
  const { clock } = tempStore(t);
  const x = await chromeLab(t, { clock, system: { processesOf: () => new Promise(() => undefined) } });
  const { running } = runningOn(x, clock);
  const asked = assert.rejects(running.need('work'), codeIs('tool_failed'));
  await clock.advance(WHOLE_START_MS + STUCK_MS - 1);
  await asked;
  assert.equal(running.why, null);
  await clock.advance(1);
  assert.equal(running.why, STUCK);
});

test(
  'chrome.recovers: the Chrome of a start that hangs is known as its own, is ended, and the next one works',
  { skip },
  async (t) => {
    const long = new Set<{ ms: number; fn: () => void }>();
    const clock: Clock = {
      now: () => systemClock.now(),
      elapsed: () => systemClock.elapsed(),
      setTimer: (ms, fn) => {
        if (ms < STUCK_MS) return systemClock.setTimer(ms, fn);
        const one = { ms, fn };
        long.add(one);
        return { cancel: () => void long.delete(one) };
      },
    };
    const pass = (ms: number): void => {
      const one = [...long].find((o) => o.ms === ms) ?? assert.fail(`nobody waits ${ms} ms`);
      long.delete(one);
      one.fn();
    };
    const mute = Promise.withResolvers<void>();
    let [asked, isMute] = [0, false];
    const ended: number[] = [];
    const x = await chromeLab(t, {
      clock,
      system: {
        processesOf: async (profile) => {
          // Once Chrome is there the Mac says nothing any more, neither to the start nor to what should end it.
          isMute ||= ++asked === 2;
          if (isMute) {
            await mute.promise;
            throw new Error('/bin/ps gave no answer');
          }
          return macBrowserSystem.processesOf(profile);
        },
        end: (ps, signal, may) => {
          ended.push(...ps.map((p) => p.pid));
          return macBrowserSystem.end(ps, signal, may);
        },
      },
    });
    const { running } = runningOn(x, clock);
    const first = assert.rejects(running.need('work'), codeIs('tool_failed'));
    await until('the first one hangs', () => isMute);
    const folder = join(x.folder, 'work');
    const was = (await macBrowserSystem.processesOf(folder)).map((p) => p.pid);
    assert.ok(was.length > 1);
    pass(WHOLE_START_MS);
    isMute = false;
    asked = 2;
    pass(STUCK_MS);
    await until('its Chrome is ended', () => ended.includes(was[0] ?? 0));
    await first;
    assert.deepEqual(await macBrowserSystem.processesOf(folder), []);
    const c = await running.need('work');
    const [{ length }, before] = [ended, asked];
    mute.resolve();
    await until('the first one has looked for what to end', () => asked > before);
    await new Promise<void>((ok) => void systemClock.setTimer(500, ok));
    assert.equal(await (await c.blank()).evaluate('1 + 1'), 2);
    assert.equal(ended.length, length, 'the late end of the first one ends nothing');
    await running.close();
  },
);

test(
  'chrome.stop_in_launch: a start that is told to end does not wait for the library',
  { skip },
  async (t) => {
    const x = await chromeLab(t);
    const { running } = runningOn(x, systemClock);
    const real = chromium.launchPersistentContext.bind(chromium);
    t.after(() => (chromium.launchPersistentContext = real));
    chromium.launchPersistentContext = (...a) => {
      real(...a).catch(() => undefined);
      return new Promise<never>(() => undefined);
    };
    const first = assert.rejects(running.need('work'), codeIs('tool_failed'));
    const left = () => macBrowserSystem.processesOf(join(x.folder, 'work'));
    while ((await left()).length === 0) await new Promise<void>((ok) => void systemClock.setTimer(20, ok));
    await withDeadline(systemClock, 15_000, running.close(), () => new Error('the start does not end'));
    await first;
    assert.deepEqual(await left(), []);
    chromium.launchPersistentContext = real;
    assert.equal(await (await (await running.need('work')).blank()).evaluate('1 + 1'), 2);
    await running.close();
  },
);

test('chrome.end_asks: right before each signal it is asked whether it may still be given', async (t) => {
  const child = spawn('/bin/sleep', ['60'], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  const ps = processesIn(
    execFileSync('/bin/ps', ['-o', 'pid=,ppid=,lstart=,command=', '-p', String(child.pid)], {
      ...{ encoding: 'utf8', env: { LC_ALL: 'C' } },
    }),
  );
  assert.equal(ps.length, 1);
  const gone = new Promise((resolve) => child.once('exit', (_code, signal) => resolve(signal)));
  await macBrowserSystem.end(ps, 'SIGKILL', () => false);
  // Its end is heard of a moment after the signal.
  await new Promise<void>((ok) => void systemClock.setTimer(300, ok));
  assert.equal(child.signalCode, null);
  await macBrowserSystem.end(ps, 'SIGKILL');
  assert.equal(await gone, 'SIGKILL');
});

test(
  'chrome.let_go: a start that was let go touches nothing of the Chrome that came after it',
  { skip },
  async (t) => {
    const stuck = Promise.withResolvers<void>();
    let asked = 0;
    const x = await chromeLab(t, {
      system: {
        processesOf: async (profile) => {
          if (++asked === 2) {
            await stuck.promise;
            throw new Error('/bin/ps gave no answer');
          }
          return macBrowserSystem.processesOf(profile);
        },
      },
    });
    const letGo = new AbortController();
    const first = assert.rejects(x.start({ letGo: letGo.signal }));
    await until('the first one hangs', () => asked === 2);
    const folder = join(x.folder, 'work');
    await macBrowserSystem.end(await macBrowserSystem.processesOf(folder), 'SIGKILL');
    while ((await macBrowserSystem.processesOf(folder)).length > 0)
      await new Promise<void>((ok) => void systemClock.setTimer(20, ok));
    letGo.abort(new Error('let go'));
    const c = await x.start();
    const pids = (await c.processes()).map((p) => p.pid);
    stuck.resolve();
    await first;
    await settle();
    const now = new Set((await c.processes()).map((p) => p.pid));
    assert.ok(pids.length > 0 && now.has(pids[0] ?? 0));
    assert.equal(await (await c.blank()).evaluate('1 + 1'), 2);
  },
);

test('chrome.no_copy: a page cannot put anything on the clipboard of the Mac', { skip }, async (t) => {
  const x = await chromeLab(t);
  // It counts the event that comes before anything is written, and then writes nothing itself.
  x.web.set('/copy', {
    body: `<title>0</title><button onclick="for(const c of ['copy','cut','Copy'])document.execCommand(c)">Take it</button>
      <input value=word><iframe srcdoc="<button onclick=&quot;document.execCommand('copy')&quot;>Inner</button>"></iframe><script>
      let n = 0;
      for (const w of [window, frames[0]]) for (const e of ['copy', 'cut'])
        w.addEventListener(e, (x) => { x.preventDefault(); document.title = String(++n); }, true);
      document.querySelector('input').select();</script>`,
  });
  const c = await x.start();
  for (const context of [c.profile, await c.publicFor('run_1')]) {
    const tab = await context.newPage();
    await tab.goto(x.web.url('shop.example.com', '/copy'));
    await tab.click('button');
    await tab.frameLocator('iframe').locator('button').click();
    const write = "navigator.clipboard.writeText('x').then(() => 'written', () => 'refused')";
    assert.deepEqual([await tab.title(), await tab.evaluate(write)], ['0', 'refused']);
  }
});

test('chrome.second_look: a Mac that says nothing of the sockets is asked once more', { skip }, async (t) => {
  let silent = 0;
  let looks = 0;
  const timers: { ms: number; fn: () => void }[] = [];
  const clock: Clock = {
    now: () => systemClock.now(),
    elapsed: () => systemClock.elapsed(),
    setTimer: (ms, fn) => {
      // Only the looks at the sockets wait so long, and the test is their time.
      if (ms < 5000 || ms > 60_000 || !isStarted) return systemClock.setTimer(ms, fn);
      timers.push({ ms, fn });
      return { cancel: () => undefined };
    },
  };
  let isStarted = false;
  const x = await chromeLab(t, {
    clock,
    system: {
      socketsOf: (pids) => {
        looks += 1;
        if (isStarted)
          return silent-- > 0
            ? Promise.reject(new Error('lsof gave no answer'))
            : macBrowserSystem.socketsOf(pids);
        // The first look belongs to the start, and what it plans after that is ours.
        isStarted = true;
        return macBrowserSystem.socketsOf(pids);
      },
    },
  });
  const c = await x.start();
  const next = async (what: string): Promise<void> => {
    const n = looks;
    await until(what, () => timers.length > 0);
    timers.shift()?.fn();
    await until(what, () => looks > n);
  };
  silent = 1;
  await next('the second look');
  await next('the look after a silence');
  assert.deepEqual([x.faults, (await c.processes()).length > 0], [[], true]);
});
