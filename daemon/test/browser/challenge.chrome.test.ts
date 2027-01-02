import assert from 'node:assert/strict';
import { after, afterEach, before, describe, test } from 'node:test';
import type { BrowserAct } from '../../src/browser/types.ts';
import { type BrowserLab, browserLab, factsOf, outlineOf, refIn } from '../support/browser-lab.ts';
import { Ends, noChrome } from '../support/chrome-lab.ts';
import { refusedWith, said, words } from '../support/core-tools.ts';
import { page } from '../support/fixture-web.ts';
import { codeIs, randomFrom } from '../support/temp-store.ts';

const CHECK = 'challenges.cloudflare.com';
const url = (path: string): string => `https://shop.example.com${path}`;

/** A site that asks whether somebody is a person. No real one is asked, and nothing here answers for the owner. */
describe('a site asks for a person', { skip: noChrome }, () => {
  let x: BrowserLab;
  let isPassed = false;
  let touched = 0;
  const ends = new Ends();
  after(() => ends.run());
  afterEach(() => x.clear());
  before(async () => {
    x = await browserLab(ends);
    x.web.net.names.set(CHECK, ['45.20.0.1']);
    x.web.set(`${CHECK}/turnstile/x`, {
      headers: { 'content-type': 'text/html', 'access-control-allow-origin': '*' },
      body: `<input type=checkbox aria-label="I am a person">
        <script>for (const e of ['pointerdown','keydown','focus','input','mousemove','wheel'])
          addEventListener(e, () => fetch('/touched'), true)</script>`,
    });
    x.web.set(`${CHECK}/touched`, () => {
      touched += 1;
      return { body: '' };
    });
    x.web.set('/guarded', () =>
      isPassed
        ? { body: page('Tents', 'The blue tent costs 120 francs') }
        : {
            ...{ status: 403, headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' } },
            body: `<title>Just a moment</title><h1>Are you a person?</h1><iframe src="https://${CHECK}/turnstile/x"></iframe>`,
          },
    );
    x.web.set('/form', {
      body: `<title>Ask</title><form method=post action="/sent"><label>Name <input name=name></label>
        <label>Town <input name=town></label><iframe title=Check src="https://${CHECK}/turnstile/x"></iframe>
        <input type=hidden name=cf-turnstile-response><button>Send</button></form>`,
    });
    x.web.set('/sent', { body: page('Thanks', 'We have it') });
  });
  const open = () => x.p.cards('challenge').filter((c) => c.state === 'open');

  test('challenge.resume: one card, nothing is sent to the page, and the run goes on after the owner', async () => {
    isPassed = false;
    const w = await x.p.atWork();
    const c = await x.b(w, 'open', { url: url('/guarded') });
    assert.equal(c.wait?.needs, 'challenge', words(c));
    const { tab } = said(c) as { tab: string };
    const [card, ...more] = open();
    assert.ok(card !== undefined && more.length === 0);
    assert.deepEqual(
      [(card.body as { site?: string }).site, (card.body as { leaseId?: string }).leaseId],
      ['shop.example.com', tab],
    );
    assert.equal(x.p.cards('approval').length, 0);
    assert.equal(await x.browser.challenges.look(tab, { asked: 'owner' }), false, 'it still stands there');
    const o = x.browser.tabs.get(tab);
    assert.ok((o.pin?.until ?? 0) - Date.now() > 23 * 3_600_000);

    isPassed = true;
    await o.page?.page.reload();
    await x.browser.challenges.look(tab, { asked: 'owner' });
    const done = await x.goOn(w, c, 'answer');
    assert.equal(said(done)['check'], 'passed', words(done));
    assert.match(outlineOf(done), /The blue tent costs 120 francs/);
    assert.equal(open().length, 0);
    assert.equal(touched, 0, 'the bot sent nothing to the check');
    await w.end();
  });

  test('the owner says no, or a page is lost: the run hears which, and the card is closed', async () => {
    isPassed = false;
    const w = await x.p.atWork();
    const c = await x.b(w, 'open', { url: url('/guarded') });
    const [card] = open();
    // As the answer of the owner does it: the card in the same transaction.
    x.p.tx((t) => {
      t.updateCard(card?.id ?? '', { state: 'resolved', resolvedBy: null });
      x.browser.challenges.giveUp(t, card?.id ?? '');
    });
    await new Promise((resolve) => setImmediate(resolve));
    const no = await x.goOn(w, c, 'answer');
    refusedWith(no, 'challenge', /did not pass/);
    assert.equal(x.browser.tabs.ofRun(w.run.id).length, 0);
    await w.end();

    const v = await x.p.atWork();
    const d = await x.b(v, 'open', { url: url('/guarded') });
    await x.browser.running.close({ atOnce: true });
    x.browser.tabs.lostAll();
    refusedWith(await x.goOn(v, d, 'answer'), 'challenge_lost', /sent nothing; open the address again/);
    assert.equal(open().length, 0);
    await v.end();
  });

  test('restart.lost_challenge: a check that comes after a press never ends in "nothing was sent"', async () => {
    isPassed = false;
    x.web.set('/ask', {
      body: '<title>Ask</title><form method=post action="/taken"><label>Text <input name=t></label><button>Send</button></form>',
    });
    x.web.set('/taken', { status: 303, headers: { location: '/guarded' } });
    const pressed = async () => {
      const w = await x.p.atWork();
      const { facts, outline } = await x.open(w, url('/ask'));
      const c = await x.act(w, facts, { kind: 'click', ref: refIn(outline, 'button', 'Send') });
      assert.equal(c.wait?.needs, 'approval', words(c));
      const waits = await x.answer(w, c);
      assert.equal(waits.wait?.needs, 'challenge', words(waits));
      return { w, c: waits };
    };
    const { w, c } = await pressed();
    await x.browser.running.close({ atOnce: true });
    x.browser.tabs.lostAll();
    const lost = await x.goOn(w, c, 'answer');
    refusedWith(lost, 'challenge_lost', /The press was made before the check.*do not press it again/);
    assert.doesNotMatch(words(lost), /nothing|open the address again/);
    assert.deepEqual([x.web.hits('/taken'), x.actionOf(c).state], [1, 'confirmed']);
    await w.end();

    // The owner does not pass it: what went before is told then too.
    const two = await pressed();
    const [card] = open();
    x.p.tx((t) => {
      t.updateCard(card?.id ?? '', { state: 'resolved', resolvedBy: null });
      x.browser.challenges.giveUp(t, card?.id ?? '');
    });
    await new Promise((resolve) => setImmediate(resolve));
    refusedWith(await x.goOn(two.w, two.c, 'answer'), 'challenge', /did not pass.*The press was made/);
    assert.equal(x.web.hits('/taken'), 2);
    await two.w.end();
  });

  test('a site that asks for a person again and again is not opened a fourth time', async () => {
    isPassed = false;
    const w = await x.p.atWork();
    for (let i = 0; i < 3; i++) {
      const c = await x.b(w, 'open', { url: url('/guarded') });
      const { tab } = said(c) as { tab: string };
      isPassed = true;
      await x.browser.tabs.get(tab).page?.page.reload();
      await x.browser.challenges.look(tab, { asked: 'owner' });
      await x.goOn(w, c, 'answer');
      await x.b(w, 'close', { tab });
      isPassed = false;
    }
    refusedWith(await x.b(w, 'open', { url: url('/guarded') }), 'challenge', /three times/);
    await w.end();
  });

  test('challenge.embedded: the other fields take input, the check none, and sending waits for the owner', async () => {
    touched = 0;
    const w = await x.p.atWork();
    const { facts, outline } = await x.open(w, url('/form'));
    assert.equal(open().length, 0, 'no card before something would be sent');
    const o = x.browser.tabs.get(facts.tab);
    const frame = /iframe.*\[ref=([^\]]+)\]/.exec(outline)?.[1] ?? '';
    refusedWith(await x.act(w, facts, { kind: 'click', ref: frame }), 'challenge', /belongs to the check/);
    const fields = ['Name', 'Town'].map((n) => refIn(outline, 'textbox', n));
    const refs = [...outline.matchAll(/\[ref=([^\]]+)\]/g)].map((m) => m[1] ?? '');
    const send = refIn(outline, 'button', 'Send');
    const others = [...refs.filter((r) => ![...fields, send].includes(r)), 'f1e1', 'f1e2', 'f2e1', 'f2e2'];
    const pick = randomFrom(7);
    let done = 0;
    let refused = 0;
    const acts = (i: number): BrowserAct => {
      if (i % 100 === 50) return { kind: 'scroll', direction: pick(2) === 0 ? 'down' : 'up' };
      // From field to field it would come to the one of the check.
      if (i % 100 === 25) return { kind: 'key', key: pick(2) === 0 ? 'Tab' : 'ArrowDown' };
      const from = i % 100 === 0 ? fields : others;
      const ref = from[pick(from.length)] ?? '';
      return pick(2) === 0 ? { kind: 'click', ref } : { kind: 'type', ref, text: `t${i}` };
    };
    await x.browser.tabs.use(o, async (p) => {
      for (let i = 0; i < 1000; i++) {
        const act = acts(i);
        try {
          await p.act(facts.snapshotId, act);
          done += 1;
        } catch (e) {
          if (codeIs('challenge')(e)) refused += 1;
          else assert.ok(codeIs('stale_reference')(e) || codeIs('invalid_argument')(e), String(e));
        }
      }
    });
    assert.ok(done >= 20 && refused >= 100, `${done} done, ${refused} refused`);
    assert.equal(touched, 0, 'no input came to the frame of the check');

    const now = await x.b(w, 'snapshot', { tab: facts.tab });
    const press = { kind: 'click', ref: refIn(outlineOf(now), 'button', 'Send') };
    const c = await x.act(w, factsOf(now), press);
    assert.equal(c.wait?.needs, 'challenge', words(c));
    assert.equal(open().length, 1);
    // The owner passes the check; its frame says so to the page.
    await o.page?.page.evaluate(`document.querySelector('[name=cf-turnstile-response]').value = 'passed'`);
    await x.browser.challenges.look(facts.tab, { asked: 'owner' });
    const passed = await x.goOn(w, c, 'answer');
    assert.equal(said(passed)['check'], 'passed', words(passed));
    const sends = await x.act(w, factsOf(passed), {
      kind: 'click',
      ref: refIn(outlineOf(passed), 'button', 'Send'),
    });
    assert.equal(sends.wait?.needs, 'approval', words(sends));
    assert.match(words(await x.answer(w, sends)), /We have it/);
    assert.equal(x.web.hits('/sent'), 1);
    await w.end();
  });
});
