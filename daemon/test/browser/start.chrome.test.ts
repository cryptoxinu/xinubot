import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { WHOLE_START_MS } from '../../src/browser/chrome/chrome.ts';
import { DROPPED, OURS } from '../../src/browser/chrome/flags.ts';
import { macBrowserSystem } from '../../src/browser/chrome/system.ts';
import { systemClock } from '../../src/clock.ts';
import { XinuError } from '../../src/errors.ts';
import type { Clock } from '../../src/ports.ts';
import { chromeLab, noChrome } from '../support/chrome-lab.ts';
import { until } from '../support/engine-start.ts';
import { page } from '../support/fixture-web.ts';
import { tempStore } from '../support/temp-store.ts';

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

test('chrome.start_ends: a Mac that never says which processes there are holds nobody for ever', async (t) => {
  const { clock } = tempStore(t);
  const never = (): Promise<never> => new Promise(() => undefined);
  const x = await chromeLab(t, { clock, system: { processesOf: never } });
  let why = '';
  const starting = x.start().catch((e: unknown) => (why = e instanceof XinuError ? e.code : 'another'));
  await clock.advance(WHOLE_START_MS);
  assert.equal(why, '', 'it is told to end first');
  await clock.advance(20_000);
  await starting;
  assert.equal(why, 'tool_failed');
});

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
