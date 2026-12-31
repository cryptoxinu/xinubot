import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { type Chrome, WHOLE_START_MS } from '../../src/browser/chrome/chrome.ts';
import { DROPPED, OURS } from '../../src/browser/chrome/flags.ts';
import { endMatching, macBrowserSystem } from '../../src/browser/chrome/system.ts';
import { MOST_WAIT_MS, Running, STUCK, STUCK_MS } from '../../src/browser/running.ts';
import { systemClock, withDeadline } from '../../src/clock.ts';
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
    assert.equal(said['startedMicros'], main?.startedMicros);
    assert.equal(typeof main?.startedMicros, 'number');
    assert.equal(main?.uid, process.getuid?.());
    assert.ok(said['boot']);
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
  'chrome.keeps_sign_in: a sign-in without a date of its end is there after a rest, and no page of the last time',
  { skip },
  async (t) => {
    const x = await chromeLab(t);
    x.web.set('/in', {
      headers: { 'content-type': 'text/html', 'set-cookie': 'member=alex; Path=/; Secure' },
      body: page('In', 'Welcome'),
    });
    x.web.set('/', (_n, q) => ({ body: page('Shop', String(q.headers['cookie'] ?? 'nobody')) }));
    const c = await x.start();
    await (await c.profile.newPage()).goto(x.web.url('shop.example.com', '/in'));
    await c.close();
    const asked = x.web.asked.length;

    const again = await x.start();
    const tab = await again.profile.newPage();
    await tab.goto(x.web.url('shop.example.com', '/'));
    assert.match(await tab.innerText('body'), /member=alex/);
    assert.deepEqual(
      [
        again.profile.pages().map((p) => new URL(p.url()).pathname),
        x.web.asked.slice(asked).some((q) => q.path === '/in'),
      ],
      [['blank', '/'], false],
    );
    // A page without an account sees nothing of it, now as before.
    const empty = await (await again.publicFor('run_1')).newPage();
    await empty.goto(x.web.url('shop.example.com', '/'));
    assert.match(await empty.innerText('body'), /nobody/);
    await again.close();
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
    system: {
      ...x.parts.system,
      version: () => Promise.resolve('1'),
      isSafe: yes,
      isGenuine: yes,
      // The check above has a stand-in Chrome, so its folder is always empty.
      processesOf: (profile, groups, known) =>
        profile.includes('.check-')
          ? Promise.resolve([])
          : x.parts.system.processesOf(profile, groups, known),
    },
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

test('chrome.start_ends: a Mac that never says which processes there are holds nobody for ever, and no Chrome begins', async (t) => {
  const { clock } = tempStore(t);
  const never = (): Promise<never> => new Promise(() => undefined);
  const x = await chromeLab(t, { clock, system: { processesOf: never } });
  const { running, starts } = runningOn(x, clock);
  for (const n of [1, 2]) {
    const asked = assert.rejects(running.need('work'), codeIs('tool_failed'));
    await clock.advance(30_000);
    await asked;
    assert.equal(starts.length, n);
  }
  // Nothing was begun, so nothing has to end.
  assert.equal(running.why, null);
  // Whoever closes it does not wait for that Mac either.
  const asked = assert.rejects(running.need('work'), codeIs('tool_failed'));
  await settle();
  await withDeadline(systemClock, 5000, running.close(), () => new Error('the close waits for the Mac'));
  await asked;
});

test(
  'lifecycle.shutdown: a page that never rests and a Mac that is silent leave no process of a real Chrome',
  { skip },
  async (t) => {
    let isSilent = false;
    const x = await chromeLab(t, {
      system: {
        processesOf: (...asked) =>
          isSilent ? new Promise(() => undefined) : macBrowserSystem.processesOf(...asked),
      },
    });
    const { running } = runningOn(x, systemClock);
    const chrome = await running.need('work');
    const busy = await chrome.profile.newPage();
    await busy.evaluate("addEventListener('beforeunload', (e) => e.preventDefault())");
    void busy.evaluate('for (;;);').catch(() => undefined);
    const profile = join(x.folder, 'work');
    assert.ok((await macBrowserSystem.processesOf(profile)).length > 2);
    isSilent = true;
    const began = systemClock.elapsed();
    await running.stop(systemClock.now() + 900);
    assert.ok(systemClock.elapsed() - began < 900);
    assert.deepEqual(await macBrowserSystem.processesOf(profile), []);
    assert.deepEqual(readdirSync(x.parts.records), []);
  },
);

test(
  'chrome.late_start: a look that comes back late does nothing to the next Chrome',
  { skip },
  async (t) => {
    const stuck = Promise.withResolvers<void>();
    let [asked, isUp] = [0, false];
    const ended: number[] = [];
    const x = await chromeLab(t, {
      system: {
        processesOf: async (profile, groups) => {
          // The Mac does not answer when the first Chrome is there, and does so only when the next one is.
          if (++asked === 2) await stuck.promise;
          return macBrowserSystem.processesOf(profile, groups);
        },
        end: (ps, signal, may) => {
          if (isUp) ended.push(...ps.map((p) => p.pid));
          return macBrowserSystem.end(ps, signal, may);
        },
      },
    });
    const { running } = runningOn(x, systemClock);
    const first = assert.rejects(running.need('work'), codeIs('tool_failed'));
    await until('the first one hangs', () => asked === 2);
    await running.close();
    await first;
    const c = await running.need('work');
    isUp = true;
    stuck.resolve();
    await new Promise<void>((ok) => void systemClock.setTimer(1000, ok));
    assert.deepEqual(ended, []);
    assert.equal(await (await c.blank()).evaluate('1 + 1'), 2);
    isUp = false;
    await running.close();
  },
);

test(
  'chrome.ended_in_start: nothing that ends one Chrome goes on when the next may start',
  { skip },
  async (t) => {
    const stop = new AbortController();
    let orders = 0;
    let isSlow = false;
    const x = await chromeLab(t, {
      system: {
        processesOf: async (profile, groups) => {
          // The first look after the order to stop is the slowest, as on a Mac that is full of other work.
          if (isSlow) {
            isSlow = false;
            await new Promise<void>((ok) => void systemClock.setTimer(3000, ok));
          }
          return macBrowserSystem.processesOf(profile, groups);
        },
        end: (ps, signal, may) => {
          orders += 1;
          return macBrowserSystem.end(ps, signal, may);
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
    const c = await x.start();
    const before = orders;
    await new Promise<void>((ok) => void systemClock.setTimer(3500, ok));
    assert.equal(orders, before, 'somebody still ends what is there');
    await c.close();
  },
);

test('chrome.told_to_end: the two minutes run from the moment at which Chrome itself is told to end', async (t) => {
  const { clock } = tempStore(t);
  const x = await chromeLab(t, { clock, system: { processesOf: () => Promise.resolve([]) } });
  // It hangs before its launch, and hears nothing.
  const way = { issue: () => new Promise<never>(() => undefined), revoke: () => undefined };
  x.parts.proxy = () => way;
  const { running, starts } = runningOn(x, clock);
  const first = assert.rejects(running.need('work'), codeIs('tool_failed'));
  await clock.advance(MOST_WAIT_MS);
  await first;
  const second = assert.rejects(running.need('work'), codeIs('tool_failed'));
  await clock.advance(WHOLE_START_MS + STUCK_MS - MOST_WAIT_MS - 1);
  assert.equal(starts.length, 1);
  await clock.advance(1);
  assert.equal(starts.length, 2, 'nothing of the first one was begun, so it is over');
  await clock.advance(MOST_WAIT_MS);
  await second;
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
    let [asked, isMute] = [0, false];
    const x = await chromeLab(t, {
      clock,
      system: {
        processesOf: (profile, groups) => {
          // Once Chrome is there the Mac says nothing any more, neither to the start nor to what should end it.
          isMute ||= ++asked === 2;
          return isMute
            ? Promise.reject(new Error('/bin/ps gave no answer'))
            : macBrowserSystem.processesOf(profile, groups);
        },
      },
    });
    const { running } = runningOn(x, clock);
    await assert.rejects(running.need('work'));
    const folder = join(x.folder, 'work');
    assert.ok((await macBrowserSystem.processesOf(folder)).length > 1, 'nobody could see it to end it');
    await until('the browser stays off', () => running.why === STUCK);
    await assert.rejects(running.need('personal'), codeIs('tool_failed'));
    isMute = false;
    pass(STUCK_MS);
    await until('it works again', () => running.why === null);
    assert.deepEqual(await macBrowserSystem.processesOf(folder), []);
    assert.equal(await (await (await running.need('work')).blank()).evaluate('1 + 1'), 2);
    await running.close();
  },
);

test(
  'chrome.beside: another program on the folder is never ended, and no Chrome begins there',
  { skip },
  async (t) => {
    const x = await chromeLab(t);
    const folder = join(x.folder, 'work');
    const c = await x.start();
    const args = ['-e', 'setTimeout(() => 0, 60_000)', '--', `--user-data-dir=${folder}`];
    const other = spawn(process.execPath, args, { stdio: 'ignore' });
    t.after(() => other.kill('SIGKILL'));
    const pids = async () => (await macBrowserSystem.processesOf(folder)).map((p) => p.pid);
    while (!(await pids()).includes(other.pid ?? 0))
      await new Promise<void>((ok) => void systemClock.setTimer(20, ok));
    assert.ok(!(await c.processes()).some((p) => p.pid === other.pid));
    await c.close();
    const left = await macBrowserSystem.processesOf(folder);
    assert.ok(left.some((p) => p.pid === other.pid));
    assert.ok(
      !left.some((p) => p.command.includes('--type=') || p.command.includes('remote-debugging-pipe')),
    );
    await assert.rejects(x.start(), codeIs('conflict'));
    assert.equal(other.signalCode, null);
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
  assert.ok(child.pid);
  const pid = child.pid;
  const ps =
    process.platform === 'darwin'
      ? await macBrowserSystem.processesOf('/unused', new Set(), new Set([pid]))
      : [
          {
            pid,
            ppid: process.pid,
            pgid: pid,
            startedAt: 1,
            startedMicros: 42,
            uid: process.getuid?.() ?? -1,
            executable: '/bin/sleep',
            command: '/bin/sleep 60',
          },
        ];
  assert.equal(ps.length, 1);
  const end = (may: () => boolean) =>
    process.platform === 'darwin'
      ? macBrowserSystem.end(ps, 'SIGKILL', may)
      : endMatching(ps, ps, 'SIGKILL', may);
  const gone = new Promise((resolve) => child.once('exit', (_code, signal) => resolve(signal)));
  await end(() => false);
  // Its end is heard of a moment after the signal.
  await new Promise<void>((ok) => void systemClock.setTimer(300, ok));
  assert.equal(child.signalCode, null);
  await end(() => true);
  assert.equal(await gone, 'SIGKILL');
});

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
      if (![5000, 60_000].includes(ms) || !isStarted) return systemClock.setTimer(ms, fn);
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
