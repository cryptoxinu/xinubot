import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import type { ComputerId } from '../../src/computers/types.ts';
import type { OpenTab } from '../../src/browser/tabs.ts';
import { type BrowserLab, SPACE, browserLab, outlineOf } from '../support/browser-lab.ts';
import { Ends, noChrome } from '../support/chrome-lab.ts';
import { PUBLIC } from '../support/fake-network.ts';
import { said, words } from '../support/core-tools.ts';
import { codeIs } from '../support/temp-store.ts';
import { type AtWork, until } from '../support/engine-start.ts';

const HOST = 'shop.example.org';
const DOOR = 'id.example.net';
const CANARY = 'canary-7312-Quill';
const COMPUTER: ComputerId = `cmp_browser_${SPACE}`;

/** A site that sends whoever signs in to another address, as many do, and that shows no name. */
describe('signing in by hand', { skip: noChrome }, () => {
  let x: BrowserLab;
  let isIn = false;
  let w: AtWork;
  let account = '';
  const home = () => ({
    body: isIn
      ? '<title>Club</title><h1>Your orders</h1>'
      : '<title>Club</title><a href="/login">Sign in</a>',
  });
  const ends = new Ends();
  after(() => ends.run());
  before(async () => {
    x = await browserLab(ends, { ads: [] });
    x.web.net.names.set(DOOR, [PUBLIC.a]);
    x.web.set(`${HOST}/`, home);
    x.web.set(`${HOST}/login`, {
      body: `<title>Login</title><form><input type=password aria-label=Password></form>
        <a id=door href="https://${DOOR}/door?state=s3cret-state">Go on with ID</a>
        <button id=window onclick="open('https://${DOOR}/door', 'w', 'width=400,height=400')">In a window</button>
        <button id=alone onclick="open('https://${DOOR}/door', '_blank', 'noopener')">In a window of its own</button>`,
    });
    x.web.set(`${DOOR}/door`, {
      body: `<title>Door</title><form action="https://${HOST}/back"><input id=who type=email aria-label=Mail>
        <input id=pw type=password aria-label=Password><button>Sign in</button></form>`,
    });
    // It shows the password that it was given, which no site should do.
    x.web.set(`${HOST}/back`, () => {
      isIn = true;
      return { body: `<title>Hello ${CANARY}</title><h1>Your password is ${CANARY}</h1>` };
    });
    x.connections.onSignedIn = (id) => {
      x.p.tx((t) => t.prepare("UPDATE accounts SET state = 'ok' WHERE id = ?").run([id]));
    };
  });
  beforeEach(async () => {
    isIn = false;
    account = x.site('club', HOST, { state: 'needs_sign_in', identity: {} });
    w = await x.p.atWork();
  });
  afterEach(async () => {
    await x.clear();
    await w.end();
    x.p.tx((t) => t.prepare("DELETE FROM accounts WHERE kind = 'site'").run([]));
  });

  const signIn = () => x.call(w, 'sign_in', { op: 'sign_in', account });
  /** The card is there and the tab waits for the owner. */
  async function begun(): Promise<{ call: Awaited<ReturnType<typeof signIn>>; o: OpenTab }> {
    const call = await signIn();
    assert.equal(call.wait?.needs, 'sign_in', words(call));
    return { call, o: x.browser.tabs.get((said(call) as { tab: string }).tab) };
  }
  const pageOf = (o: OpenTab) => o.page?.page ?? assert.fail('no page');
  const kept = (): string =>
    x.p.read((r) =>
      ['events', 'leases', 'cards', 'messages', 'steps', 'actions']
        .map((t) => JSON.stringify(r.prepare(`SELECT * FROM ${t}`).all()))
        .join(''),
    ) + x.p.f.lines.join('');

  test('byhand.elsewhere, byhand.fresh: the owner signs in at another address, and the bot gets a page loaded after that', async () => {
    const { call, o } = await begun();
    const page = pageOf(o);
    await page.click('#door');
    await page.waitForURL(`https://${DOOR}/**`);
    await assert.rejects(x.browser.snapshot(x.browser.tabs.view(o)), codeIs('lease_limit'));
    assert.deepEqual(
      [x.browser.tabs.view(o).url, x.browser.tabs.view(o).title],
      [`https://${HOST}/login`, ''],
    );
    await page.fill('#pw', CANARY);
    await page.click('button');
    await page.waitForURL(`https://${HOST}/back**`);
    assert.equal(await x.browser.challenges.look(o.id, { asked: 'owner' }), true);
    await assert.rejects(x.browser.snapshot(x.browser.tabs.view(o)), codeIs('lease_limit'));
    assert.deepEqual(said(await x.goOn(w, call, 'answer')), { ok: true, how: 'owner', tab: o.id });

    const seen = await x.b(w, 'snapshot', { tab: o.id });
    assert.match(outlineOf(seen), /Your orders/);
    assert.equal(said(seen)['url'], `https://${HOST}/`);
    assert.doesNotMatch(words(seen) + outlineOf(seen) + kept(), /canary|s3cret-state/i);
    // Without the owner's hands the tab stays at the site.
    await assert.rejects(
      x.browser.open(x.browser.tabs.view(o), `https://${DOOR}/door`),
      codeIs('policy_blocked'),
    );
  });

  test('byhand.window: a window of the sign-in is a part of that page, for the owner alone, and ends with it', async () => {
    const pcs = x.p.port('browserComputers');
    /** What somebody who looks on was told last to look at. */
    let front: unknown = null;
    pcs.onChange(() => (front = pcs.shown(COMPUTER)?.page ?? null));
    const { call, o } = await begun();
    for (const [i, button] of ['#window', '#alone'].entries()) {
      await pageOf(o).click(button);
      await until('the window is there', () => o.above.length === i + 1);
    }
    const [first, second] = o.above;
    await second?.page.waitForSelector('#pw');
    assert.deepEqual(
      x.browser.tabs.all.map((t) => t.id),
      [o.id],
      'no tab that a bot could name',
    );
    assert.equal(pcs.shown(COMPUTER)?.page, second?.page, 'the owner sees what came last');
    assert.equal(front, second?.page, 'and whoever looks on already heard of it');
    assert.equal(await pcs.sensitive(COMPUTER), true);
    await second?.page.fill('#pw', CANARY);
    await second?.page.close();
    assert.equal(pcs.shown(COMPUTER)?.page, first?.page);
    await until('the one below is told', () => front === first?.page);

    isIn = true;
    await pageOf(o).goto(`https://${HOST}/`);
    assert.equal(await x.browser.challenges.look(o.id, { asked: 'owner' }), true);
    const done = await x.goOn(w, call, 'answer');
    assert.equal(first?.page.isClosed(), true);
    assert.equal(pcs.shown(COMPUTER)?.page, pageOf(o));
    assert.equal(front, pageOf(o));
    await x.browser.darken(o);
    assert.equal(front, null, 'nobody is left looking into the dark');
    x.browser.lighten(o, null);
    assert.equal(front, pageOf(o));
    const seen = await x.b(w, 'snapshot', { tab: o.id });
    assert.doesNotMatch(words(done) + words(seen), /popups|Door/);
  });

  test('byhand.last_window: one that opens while the bot gets the tab back goes too', async () => {
    const { call, o } = await begun();
    isIn = true;
    // A page that opens a window a moment after a click of the owner, when the bot gets the tab back already.
    const opens = `setTimeout(() => open('https://${DOOR}/door', 'w'), 500)`;
    x.web.set(`${HOST}/`, {
      body: `<title>Club</title><h1>Your orders</h1><button id=late onclick="${opens}">Later</button>`,
    });
    await pageOf(o).goto(`https://${HOST}/`);
    assert.equal(await x.browser.challenges.look(o.id, { asked: 'owner' }), true);
    const context = pageOf(o).context();
    const before = context.pages().length;
    let opened = 0;
    context.on('page', () => (opened += 1));
    x.web.set(`${HOST}/`, async () => {
      await new Promise((r) => setTimeout(r, 1500));
      return { body: '<title>Club</title><h1>Your orders</h1>' };
    });
    await pageOf(o).click('#late');
    try {
      await x.goOn(w, call, 'answer');
      assert.equal(opened, 1);
      await until('the window is gone', () => context.pages().length === before);
      assert.deepEqual([o.above.length, x.browser.tabs.all.length, o.hold], [0, 1, null]);
    } finally {
      x.web.set(`${HOST}/`, home);
    }
  });

  test('byhand.nobodys_window: a window that nobody says who opened is closed, beside a tab of the owner', async () => {
    const { o } = await begun();
    const page = await pageOf(o).context().newPage();
    await until('it is closed', () => page.isClosed());
    assert.deepEqual([o.above.length, x.browser.tabs.all.length], [0, 1]);
  });

  test('byhand.elsewhere_still: a run that asks does not lead the owner away from another address', async () => {
    const { call, o } = await begun();
    // They are at the other address, between two of its pages, and nothing there looks like a form.
    x.web.set(`${DOOR}/wait`, { body: '<title>Door</title><h1>Look at your other device</h1>' });
    await pageOf(o).goto(`https://${DOOR}/wait`);
    assert.equal(said(await x.goOn(w, call, 'owner_message'))['reason'], 'needs_owner');
    const between = await signIn();
    assert.equal(between.wait?.needs, 'sign_in', words(between));
    assert.equal(pageOf(o).url(), `https://${DOOR}/wait`, 'the page was not led away');
  });

  test('byhand.still: a run that asks again moves nothing under the hands of the owner', async () => {
    const { call, o } = await begun();
    await pageOf(o).fill('input[type=password]', CANARY);
    const told = await x.goOn(w, call, 'owner_message');
    assert.equal(said(told)['reason'], 'needs_owner');
    const again = await signIn();
    assert.equal(again.wait?.needs, 'sign_in', words(again));
    assert.equal(
      await pageOf(o).inputValue('input[type=password]'),
      CANARY,
      'what they typed still stands there',
    );
    // They said in the talk that it is done, and it is: the same question is enough then.
    isIn = true;
    await pageOf(o).goto(`https://${HOST}/`);
    assert.equal(said(await x.goOn(w, again, 'owner_message'))['reason'], 'needs_owner');
    const third = await signIn();
    assert.deepEqual(said(third), { ok: true, how: 'owner', tab: o.id });
    assert.doesNotMatch(kept(), /canary/i);
  });
});
