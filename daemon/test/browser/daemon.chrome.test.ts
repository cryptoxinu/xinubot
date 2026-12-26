import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Browser } from '../../src/browser/service.ts';
import { refIn, testChrome } from '../support/browser-lab.ts';
import { noChrome } from '../support/chrome-lab.ts';
import { type FixtureWeb, page, startFixtureWeb } from '../support/fixture-web.ts';
import { until } from '../support/model-lab.ts';
import { textOf } from '../support/loop-lab.ts';
import type { ScriptEvent, Turn } from '../support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const SHOP = 'https://shop.example.com';
const says = (text: string, ...before: ScriptEvent[]): Turn => ({
  events: [...before, { text }, { stop: 'end' }],
});
const browser = (args: JsonObject): Turn => ({
  events: [{ tool_call: { name: 'browser', args } }, { stop: 'tool_calls' }],
});
/** An act of a model that reads what the page looked like last. */
const acts = (d: () => WholeDaemon, action: (outline: string) => JsonObject): Turn => ({
  get events() {
    const seen = textOf(d().script.seen.at(-1)).replaceAll('\\"', '"').replaceAll('\\n', '\n');
    const last = (name: string): string =>
      [...seen.matchAll(new RegExp(`"${name}":"([^"]+)"`, 'g'))].at(-1)?.[1] ??
      assert.fail(`no ${name} in ${seen}`);
    const outline = seen.slice(seen.lastIndexOf('[page '));
    const at = { tab: last('tab'), snapshotId: last('snapshotId') };
    return browser({ op: 'act', ...at, action: action(outline) }).events;
  },
});
const started = async (t: Parameters<typeof wholeDaemon>[0], web: FixtureWeb, turns: Turn[]) => {
  const d = await wholeDaemon(t, turns, { web, browser: testChrome(web) });
  assert.equal(await d.host.need('browser'), 'ready');
  return d;
};
const cards = (d: WholeDaemon, kind: string) =>
  d.rows('SELECT id, state FROM cards WHERE kind = ? ORDER BY id', kind);

test(
  'daemon.browser: a message leads to a form that is filled in, and is sent after the yes on the phone',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    web.set('/contact', {
      body: `<title>Contact</title><form method=post action="/sent">
      <label>Message <textarea name=text></textarea></label><button>Send</button></form>`,
    });
    web.set('/sent', { body: page('Thanks', 'They answer tomorrow') });
    const turns = [
      browser({ op: 'open', url: `${SHOP}/contact` }),
      acts(d, (o) => ({
        kind: 'type',
        ref: refIn(o, 'textbox', 'Message'),
        text: 'Is the blue tent dry inside?',
      })),
      acts(d, (o) => ({ kind: 'click', ref: refIn(o, 'button', 'Send') })),
      says('I have asked them. They answer tomorrow.'),
    ];
    let daemon: WholeDaemon | null = null;
    function d(): WholeDaemon {
      return daemon ?? assert.fail('it has not started');
    }
    daemon = await started(t, web, turns);
    const thread = await daemon.thread();
    const text = `Ask on ${SHOP}/contact whether the blue tent is dry inside.`;
    assert.equal(await daemon.ask(thread, text), 'needs_owner', daemon.lines.slice(-8).join(''));
    assert.equal(web.hits('/sent'), 0);
    assert.equal(await daemon.settled(await daemon.approve(), 'needs_owner'), 'succeeded');
    daemon.script.check();
    assert.equal(web.hits('/sent'), 1);
    assert.match(textOf(daemon.script.seen.at(-1)), /They answer tomorrow/);
    const running = daemon;
    await until(
      'no tab outlives its run',
      () => running.rows("SELECT id FROM leases WHERE kind = 'tab'").length === 0,
    );
    assert.doesNotMatch(daemon.lines.join(''), /blue tent|\/contact/);
  },
);

test(
  'challenge.resume: the owner answers on the phone, and the run goes on in the same tab',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    let isPassed = false;
    web.set('/guarded', () =>
      isPassed
        ? { body: page('Tents', 'The blue tent costs 120 francs') }
        : {
            ...{ status: 403, headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' } },
            body: '<title>Just a moment</title><h1>Are you a person?</h1>',
          },
    );
    const d = await started(t, web, [
      browser({ op: 'open', url: `${SHOP}/guarded` }),
      says('The blue tent costs 120 francs.'),
    ]);
    const thread = await d.thread();
    assert.equal(await d.ask(thread, 'What does the blue tent cost there?'), 'needs_owner');
    const [card] = cards(d, 'challenge');
    const id = String(card?.['id']);
    const [tab] = (d.host.port('browser') as Browser).tabs.all;
    // Said too early: the check still stands there, and so does the card.
    await d.phone.change('POST', `/cards/${id}/answer`, { answer: { action: 'done_at_mac' } });
    assert.equal(cards(d, 'challenge')[0]?.['state'], 'open');
    isPassed = true;
    // It is seen by itself that the check is gone.
    await tab?.page?.page.reload();
    const run = String(d.rows('SELECT id FROM runs')[0]?.['id']);
    assert.equal(await d.settled(run, 'needs_owner'), 'succeeded');
    d.script.check();
    assert.deepEqual([cards(d, 'challenge')[0]?.['state'], cards(d, 'approval').length], ['resolved', 0]);
    assert.match(textOf(d.script.seen.at(-1)), /The blue tent costs 120 francs/);
  },
);

test(
  'restart.lost_challenge: a daemon that ends and is killed says so once, and the job goes on',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    web.set('/guarded', {
      ...{ status: 403, headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' } },
      body: '<title>Just a moment</title>',
    });
    const d = await started(t, web, [
      browser({ op: 'open', url: `${SHOP}/guarded` }),
      says('', { stall_ms: 15_000 }),
      says('The site stopped me. Shall I try again?'),
    ]);
    assert.equal(await d.ask(await d.thread(), 'What does the blue tent cost there?'), 'needs_owner');
    d.phone.drop();
    const first = await d.asProcess();
    await until('the model is asked', () => d.script.seen.length >= 2, 120_000);
    first.child.kill('SIGKILL');
    await first.ended;
    assert.equal(cards(d, 'challenge')[0]?.['state'], 'lost');
    const second = await d.asProcess();
    await until('the model is asked', () => d.script.seen.length >= 3, 120_000);
    await second.helper.call('daemon.shutdown', {});
    await second.ended;
    assert.match(textOf(d.script.seen[1]), /challenge_lost/);
    assert.equal(web.hits('/guarded'), 1, 'nothing is opened by itself');
  },
);

test(
  'restart.lost_challenge: a form was sent before the check came, and after a restart nobody is told to send it again',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    web.set('/contact', {
      body: `<title>Contact</title><form method=post action="/sent">
      <label>Message <textarea name=text></textarea></label><button>Send</button></form>`,
    });
    web.set('/sent', { status: 303, headers: { location: '/guarded' } });
    web.set('/guarded', {
      ...{ status: 403, headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' } },
      body: '<title>Just a moment</title>',
    });
    let daemon: WholeDaemon | null = null;
    const d = (): WholeDaemon => daemon ?? assert.fail('it has not started');
    daemon = await started(t, web, [
      browser({ op: 'open', url: `${SHOP}/contact` }),
      acts(d, (o) => ({ kind: 'click', ref: refIn(o, 'button', 'Send') })),
      says('I do not know yet whether they have it.'),
    ]);
    const thread = await daemon.thread();
    assert.equal(await daemon.ask(thread, `Write to ${SHOP}/contact`), 'needs_owner');
    await daemon.approve();
    await until('the site asks for a person', () => cards(d(), 'challenge').length === 1, 60_000);
    assert.equal(web.hits('/sent'), 1);
    daemon.phone.drop();
    const again = await daemon.asProcess();
    await until('the model is asked', () => d().script.seen.length >= 3, 120_000);
    await again.helper.call('daemon.shutdown', {});
    await again.ended;
    const told = textOf(daemon.script.seen[2]);
    assert.match(told, /challenge_lost: [^"]*The press was made before the check came/);
    assert.doesNotMatch(told, /nothing was sent|sent nothing/);
    assert.equal(web.hits('/sent'), 1);
    assert.equal(daemon.rows("SELECT state FROM actions WHERE tool = 'browser'")[0]?.['state'], 'confirmed');
  },
);
