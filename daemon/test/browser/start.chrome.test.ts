import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DROPPED, OURS } from '../../src/browser/chrome/flags.ts';
import { macBrowserSystem } from '../../src/browser/chrome/system.ts';
import { chromeLab, noChrome } from '../support/chrome-lab.ts';
import { page } from '../support/fixture-web.ts';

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
