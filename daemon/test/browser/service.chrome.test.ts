import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { availableParallelism, loadavg } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { type BrowserContext, type Page, chromium } from 'playwright-core';
import { macBrowserSystem } from '../../src/browser/chrome/system.ts';
import { Tab } from '../../src/browser/page/tab.ts';
import type { OpenTab } from '../../src/browser/tabs.ts';
import { systemClock, withDeadline } from '../../src/clock.ts';
import { XinuError } from '../../src/errors.ts';
import { type BrowserLab, browserLab, outlineOf, refIn } from '../support/browser-lab.ts';
import { Ends, noChrome } from '../support/chrome-lab.ts';
import { said } from '../support/core-tools.ts';
import { until } from '../support/engine-start.ts';
import { page } from '../support/fixture-web.ts';
import { codeIs } from '../support/temp-store.ts';

const SHOP = 'https://shop.example.com';
const TABS = 500;
const GB = 1024 ** 3;

/** The service with its real Chrome, asked as other lanes ask it: without a model and without a tool. */
describe('the browser service', { skip: noChrome }, () => {
  let x: BrowserLab;
  const ends = new Ends();
  after(() => ends.run());
  afterEach(() => x.clear());
  before(async () => {
    x = await browserLab(ends, { ads: ['a.example.net'] });
    x.web.set('/', { body: page('Shop', 'Open all day') });
  });
  /** A tab of the owner in this space, with no run at work. */
  const own = (space: string, wait = true): Promise<OpenTab> =>
    x.browser.take({ runId: null, space, as: 'public' }, { wait });
  const profiles = (): string => join(x.p.f.dir.root, 'profiles');
  const of = (key: string) => macBrowserSystem.processesOf(join(profiles(), key));
  /** Every process of a Chrome of this test, that of a try of the version too. */
  const running = async () => {
    const all = await Promise.all(['work', 'personal', '.check-0', '.check-1'].map(of));
    return all.flat();
  };
  const leases = (): number =>
    x.p.read((r) => r.prepare("SELECT id FROM leases WHERE kind = 'tab'").all()).length;
  const memory = async (): Promise<number> => (await x.browser.running.need('work')).memory();

  test('popup.held: a window that is led on while its own rules come to stand does not get to a forbidden address', async (t) => {
    const KEYS = 'blog.example.org';
    x.p.item('thing_setting', `browser.control_site.${KEYS}`, true);
    x.web.set(`${KEYS}/leave`, { body: page('Left', 'You have left') });
    x.web.set('/second', { body: page('Second', 'A second window') });
    const o = await own('work');
    await x.browser.visit(o, `${SHOP}/`);
    const opener = o.page?.page;
    assert.ok(opener !== undefined);
    const second = () => x.browser.tabs.all.find((a) => a !== o && a.page?.url.endsWith('/second') === true);
    /** Every other tab is given back, once it is there or its window was closed for where it went. */
    const rest = async (window: Page): Promise<void> => {
      const others = () => x.browser.tabs.all.filter((a) => a !== o);
      await until('the window has a tab', () => window.isClosed() || others().some((a) => a.page !== null));
      for (const a of others()) await x.browser.drop(a);
    };
    const leave = `https://${KEYS}/leave`;

    // In the moment in which its guard begins, a request can be held by the gate of the whole browser alone.
    await opener.evaluate("void window.open('/second')");
    await until('the window has rules of its own', () => second() !== undefined);
    const view = second()?.page;
    assert.ok(view instanceof Tab);
    await view.guard.session?.send('Fetch.disable');
    const lead = (url: string): Promise<string> =>
      view.page.goto(url).then(
        () => 'there',
        (e: unknown) => (/ERR_BLOCKED_BY_CLIENT/.test(String(e)) ? 'refused' : String(e)),
      );
    assert.equal(await lead(`${SHOP}/`), 'there');
    assert.equal(await lead(leave), 'refused');
    await rest(view.page);

    // The same moment as it comes by itself.
    const TRIES = 30;
    const before = x.web.hits('/second');
    for (let n = 0; n < TRIES; n++) {
      const opened = opener.waitForEvent('popup');
      const on = `setTimeout(()=>{window.open('${leave}','w${n}');r()},${10 + (n % 8) * 3})`;
      await opener.evaluate(`new Promise((r)=>{window.open('/second','w${n}');${on}})`);
      await rest(await opened);
    }
    t.diagnostic(`${x.web.hits(`${KEYS}/leave`)} of ${TRIES} arrived`);
    assert.ok(x.web.hits('/second') > before);
    assert.equal(x.web.hits(`${KEYS}/leave`), 0);
    x.p.item('thing_setting', `browser.control_site.${KEYS}`, null);
  });

  test('popup.named: a window that comes long after its press is named by the next snapshot, once', async () => {
    const gate = Promise.withResolvers<void>();
    x.web.set('/late', () => gate.promise.then(() => ({ body: page('Late', 'It came late') })));
    x.web.set('/opens', {
      body: `<title>Opens</title><button aria-expanded=false onclick="window.open('/late')">Details</button>`,
    });
    const w = await x.p.atWork();
    const { facts, outline } = await x.open(w, `${SHOP}/opens`);
    const c = await x.act(w, facts, { kind: 'click', ref: refIn(outline, 'button', 'Details') });
    const names = [said(c)['popups']];
    gate.resolve();
    await until('the window has a tab', () => x.browser.tabs.ofRun(w.run.id).length === 2);
    const look = async (tab: string) => x.b(w, 'snapshot', { tab });
    names.push(said(await look(facts.tab))['popups']);
    names.push(said(await look(facts.tab))['popups']);
    const told = names.flatMap((n) => (n ?? []) as string[]);
    assert.equal(told.length, 1, JSON.stringify(names));
    assert.match(outlineOf(await look(told[0] ?? '')), /It came late/);
    await w.end();
  });

  test('popup.after_hold: a window that the page opened while somebody held the tab is never one of the bot', async () => {
    const o = await own('work');
    await x.browser.visit(o, `${SHOP}/`);
    const opener = o.page?.page;
    assert.ok(opener !== undefined);
    const { tabs } = x.browser;
    /** Opens a window whose page comes only when `then` is over, and tells whether it became a tab. */
    const opens = async (path: string, then: () => Promise<void>): Promise<boolean> => {
      const gate = Promise.withResolvers<void>();
      x.web.set(path, () => gate.promise.then(() => ({ body: page('Slow', 'It came late') })));
      const windows: Page[] = [];
      opener.context().once('page', (p) => void windows.push(p));
      await opener.evaluate(`void window.open('${path}')`);
      await until('the window asks for its page', () => x.web.hits(path) === 1);
      await then();
      gate.resolve();
      const isTab = (): boolean => tabs.all.some((a) => a !== o && a.page?.page === windows[0]);
      await until('the window has come', () => windows[0]?.isClosed() === true || isTab());
      return isTab();
    };
    const held = await x.browser.hold(o.id, 'owner');
    assert.equal(await opens('/held', () => held.release()), false);
    assert.deepEqual([tabs.all.length, o.opened.length, o.closed], [1, 0, 0]);
    assert.equal(await opens('/free', () => Promise.resolve()), true, 'afterwards it is as ever');
    for (const a of tabs.all) await x.browser.drop(a);
  });

  test('computer.room: three tabs, the fourth waits in the line, and advertising is refused', async () => {
    const [a, , c] = [await own('work'), await own('work'), await own('work')];
    await assert.rejects(own('work', false), codeIs('lease_limit'));
    let isServed = false;
    const fourth = own('work').then((o) => {
      isServed = true;
      return o;
    });
    await x.browser.visit(c, `${SHOP}/`);
    assert.equal(isServed, false);
    await x.browser.drop(a);
    await fourth;

    x.web.set('a.example.net/a.js', { headers: { 'content-type': 'text/javascript' }, body: 'top.ad = 1' });
    x.web.set('/with-ads', {
      body: '<title>News</title><h1>News</h1><script src="https://a.example.net/a.js"></script>',
    });
    const hasAd = async (): Promise<unknown> => {
      await x.browser.visit(c, `${SHOP}/with-ads`);
      return c.page?.page.evaluate('[window.ad ?? 0, devicePixelRatio]');
    };
    assert.deepEqual([await hasAd(), x.web.hits('a.example.net/a.js')], [[0, 1], 0]);
    x.p.item('thing_setting', `browser.site.${SHOP}`, { ads: true });
    assert.deepEqual(await hasAd(), [1, 1]);
    x.p.item('thing_setting', `browser.site.${SHOP}`, null);
  });

  test('profile.per_space: a cookie of one space is in no other, and clearing one leaves the other', async () => {
    const seen: string[] = [];
    x.web.set('/kept', (_, { headers }) => {
      seen.push(String(headers['cookie'] ?? ''));
      return { body: '<title>Kept</title>' };
    });
    /** What the page finds in the profile of this space, which keeps `leaves` afterwards. */
    // Without the rules of the service, which let no page load that they do not know.
    await x.browser.running.close();
    const visit = async (space: string, leaves = ''): Promise<string | undefined> => {
      const chrome = await x.browser.running.need(space);
      const tab = await chrome.profile.newPage();
      await tab.goto(`${SHOP}/kept`);
      if (leaves !== '') await tab.evaluate(`document.cookie = 'who=${leaves}; max-age=9999; secure'`);
      await tab.close();
      assert.ok((await of(space)).length > 0, 'it is found');
      assert.deepEqual(await of(space === 'work' ? 'personal' : 'work'), [], 'one Chrome at a time');
      return seen.at(-1);
    };
    assert.equal(await visit('work', 'work'), '');
    assert.equal(await visit('personal', 'personal'), '');
    assert.equal(await visit('work'), 'who=work');
    await x.browser.clearProfile('work');
    assert.equal(existsSync(join(profiles(), 'work')), false);
    assert.equal(await visit('personal'), 'who=personal');
    assert.equal(await visit('work'), '');
  });

  test('computer.browser_source: the owner opens it, sees one tab, holds it and leaves nothing', async () => {
    const pcs = x.p.port('browserComputers');
    const id = 'cmp_browser_work' as const;
    await x.browser.running.close();
    const told: string[] = [];
    pcs.onChange((c) => void (c.id === id && told.push(c.state)));
    const state = () => pcs.list().find((c) => c.id === id)?.state;
    assert.equal(state(), 'asleep');
    assert.equal(pcs.shown(id), null);
    const over = pcs.watch(id);
    assert.equal((await pcs.start(id, 'owner')).state, 'awake');
    assert.equal(x.browser.tabs.all.length, 1);
    assert.equal(await pcs.allowed(id, 'public', { signed: false }), true);
    assert.equal(pcs.shown(id)?.origin, 'null');
    await pcs.start(id, 'owner');
    assert.equal(x.browser.tabs.all.length, 1, 'it opens one tab');

    // Its picture is there although no window is in front, and only for whoever asks for it.
    const w = await x.p.atWork();
    const fields = '<label>Name <input id=n></label><label>Password <input id=p type=password></label>';
    x.web.set('/desk', { body: `<title>Desk</title><h1>Desk</h1><a href="${SHOP}/desk">Shop</a>${fields}` });
    const first = await x.open(w, 'https://news.example.org/desk');
    const { facts } = await x.open(w, `${SHOP}/desk`);
    const seen = pcs.shown(id);
    assert.deepEqual([seen?.tab, seen?.origin], [facts.tab, SHOP], 'the tab that the bot acted on last');
    assert.equal(await seen?.page.evaluate('document.visibilityState'), 'visible');
    assert.equal(pcs.list().find((c) => c.id === id)?.work?.runId, w.run.id);
    const frame = Promise.withResolvers<string>();
    seen?.session.on('Page.screencastFrame', ({ data }) => void frame.resolve(data));
    await seen?.session.send('Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: 1280 });
    assert.ok((await frame.promise).length > 1000);
    await seen?.session.send('Page.stopScreencast');

    // What an input of the owner falls on, for "Show me": never what stands in it.
    const middleOf = async (css: string): Promise<{ x: number; y: number }> => {
      const box = await seen?.page.locator(css).boundingBox();
      return { x: (box?.x ?? 0) + 5, y: (box?.y ?? 0) + 5 };
    };
    const where = { origin: SHOP, path: '/desk', role: 'textbox', otherTab: false };
    assert.deepEqual(await pcs.target(id, facts.tab, await middleOf('#n')), {
      ...{ ...where, label: 'Name', secret: false },
    });
    assert.deepEqual(await pcs.target(id, 'lse_other', await middleOf('#p')), {
      ...{ ...where, label: 'Password', secret: true, otherTab: true },
    });

    // Another tab of the same run is named by its site and shown when it is asked for.
    assert.deepEqual(pcs.also(id), [{ at: first.facts.tab, name: 'news.example.org' }]);
    assert.equal(pcs.shown(id, first.facts.tab)?.origin, 'https://news.example.org');
    assert.throws(() => pcs.shown('cmp_browser_personal', first.facts.tab), codeIs('not_found'));
    await x.b(w, 'close', { tab: first.facts.tab });

    pcs.freeze(id, true);
    for (const op of [
      x.b(w, 'snapshot', { tab: facts.tab }),
      x.act(w, facts, { kind: 'scroll', direction: 'down' }),
      x.b(w, 'screenshot', { tab: facts.tab }),
      x.b(w, 'open', { url: `${SHOP}/`, tab: facts.tab }),
    ])
      assert.match(JSON.stringify((await op).content), /the owner has the browser now/);
    await seen?.page.locator('#n').pressSequentially('Alex');
    assert.deepEqual(await pcs.lookCheck(id), { ok: false, why: ['filled_field', 'owner_tab'] });
    pcs.freeze(id, false);
    await pcs.closeOwnerItems(id);
    assert.equal(x.browser.tabs.all.length, 1);
    assert.notEqual((await x.b(w, 'snapshot', { tab: facts.tab })).isError, true);
    await assert.rejects(pcs.stop(id), codeIs('conflict'));
    await w.end();
    over();
    assert.ok((await running()).length > 0);
    await pcs.stop(id);
    assert.deepEqual([state(), await running()], ['asleep', []]);
    assert.ok(told.includes('awake') && told.at(-1) === 'asleep', told.join());
    await assert.rejects(pcs.start('cmp_browser_nowhere', 'owner'), codeIs('not_found'));
  });

  test('a pause closes everything within two seconds, and afterwards it works again', async (t) => {
    const w = await x.p.atWork();
    await x.open(w, `${SHOP}/`);
    assert.ok((await running()).length > 0);
    const from = systemClock.elapsed();
    await x.browser.pause();
    const took = systemClock.elapsed() - from;
    assert.deepEqual([x.browser.tabs.all.length, leases(), await running()], [0, 0, []]);
    t.diagnostic(`${Math.round(took)} ms`);
    // A Mac that is full of other work takes longer to say which processes there are.
    const isCalm = (loadavg()[0] ?? 0) < 2 * availableParallelism();
    assert.ok(took < (isCalm ? 2000 : 10_000), `${Math.round(took)} ms`);
    await x.open(w, `${SHOP}/`);
    await w.end();
  });

  test('lifecycle.pause_in_start: a pause ends a Chrome that is only starting', async () => {
    for (const ms of [0, 200, 500]) {
      await x.browser.running.close();
      assert.deepEqual(await running(), []);
      const o = await own('work');
      const opening = x.browser.visit(o, `${SHOP}/`).then(
        () => 'open',
        () => 'ended',
      );
      // Its first process is there, and the page is not.
      while ((await running()).length === 0)
        await new Promise((ok) => void systemClock.setTimer(5, () => ok(null)));
      await new Promise<void>((ok) => void systemClock.setTimer(ms, ok));
      const both = Promise.all([opening, x.browser.pause()]);
      const [how] = await withDeadline(
        systemClock,
        20_000,
        both,
        () => new Error(`a pause at ${ms} ms hangs`),
      );
      if (ms === 0) assert.equal(how, 'ended');
      assert.deepEqual([x.browser.running.state('work'), await running()], ['stopped', []], `${ms} ms`);
    }
    const w = await x.p.atWork();
    await x.open(w, `${SHOP}/`);
    await w.end();
  });

  test('lifecycle.pause_sweep: a pause ends at each moment at which Chrome makes its first pages', async (t) => {
    // Counted from the step of the start and not from its beginning, or a slower machine would miss the moment.
    let making = Promise.withResolvers<void>();
    const real = chromium.launchPersistentContext.bind(chromium);
    t.after(() => (chromium.launchPersistentContext = real));
    chromium.launchPersistentContext = async (...a) => {
      const profile = await real(...a);
      const browser = profile.browser() ?? assert.fail('no browser');
      const make = browser.newContext.bind(browser);
      browser.newContext = (o) => {
        making.resolve();
        return make(o);
      };
      return profile;
    };
    for (let ms = 0; ms <= 300; ms += 15) {
      await x.browser.running.close();
      making = Promise.withResolvers<void>();
      const o = await own('work');
      const opening = x.browser.visit(o, `${SHOP}/`).catch(() => undefined);
      await making.promise;
      await new Promise<void>((ok) => void systemClock.setTimer(ms, ok));
      const both = Promise.all([opening, x.browser.pause()]);
      await withDeadline(systemClock, 20_000, both, () => new Error(`a pause after ${ms} ms hangs`));
      assert.deepEqual([x.browser.tabs.all.length, leases(), await running()], [0, 0, []], `${ms} ms`);
    }
  });

  test('lifecycle.pause_in_page: a pause ends also when the library forgets the page that it was to open', async () => {
    // One with the pages of nobody, and one with those of an account, which has a profile of its own.
    const club = { account: x.site('club', 'shop.example.com') };
    for (const as of ['public', club] as const) {
      const key = as === 'public' ? 'work' : `work/${as.account}`;
      const { profile } = await x.browser.running.need(key);
      const asked = Promise.withResolvers<void>();
      const forgets = (c: BrowserContext): BrowserContext => {
        c.newPage = () => {
          asked.resolve();
          return new Promise<never>(() => undefined);
        };
        return c;
      };
      const browser = profile.browser() ?? assert.fail('no browser');
      const make = browser.newContext.bind(browser);
      browser.newContext = async (o) => forgets(await make(o));
      forgets(profile);
      const o = await x.browser.take({ runId: null, space: 'work', as }, { wait: true });
      const opening = x.browser.visit(o, `${SHOP}/`).then(
        () => 'open',
        () => 'ended',
      );
      await asked.promise;
      await withDeadline(systemClock, 20_000, x.browser.pause(), () => new Error('the pause does not end'));
      assert.deepEqual([await opening, x.browser.tabs.all.length, leases()], ['ended', 0, 0]);
      assert.deepEqual(await running(), []);
    }
    const o = await own('work');
    await x.browser.visit(o, `${SHOP}/`);
    await x.browser.drop(o);
  });

  test('lifecycle.two_tabs: a pause ends also when two tabs of nobody were just closed and the library forgets that', async () => {
    for (const what of ['page', 'context'] as const) {
      const both = [await own('work'), await own('work')];
      for (const o of both) await x.browser.visit(o, `${SHOP}/`);
      const page = both[0]?.page?.page ?? assert.fail('no page');
      const asked = Promise.withResolvers<void>();
      (what === 'page' ? page : page.context()).close = () => {
        asked.resolve();
        return new Promise<never>(() => undefined);
      };
      const drops = both.map((o) => x.browser.drop(o));
      await asked.promise;
      await withDeadline(systemClock, 20_000, x.browser.pause(), () => new Error('the pause does not end'));
      await withDeadline(systemClock, 1000, Promise.all(drops), () => new Error('a tab does not close'));
      assert.deepEqual([x.browser.tabs.all.length, leases(), await running()], [0, 0, []], what);
    }
  });

  test('lifecycle.dropped_tab: a page that fails because its tab was closed starts no other Chrome', async () => {
    const both = [await own('work'), await own('work')];
    const [there, coming] = both;
    if (there === undefined || coming === undefined) assert.fail('no tab');
    await x.browser.visit(there, `${SHOP}/`);
    const { chrome } = x.browser.running;
    const context = there.page?.page.context() ?? assert.fail('no page');
    const asked = Promise.withResolvers<void>();
    const isClosed = new Promise<void>((resolve) => context.once('close', () => resolve()));
    context.newPage = async () => {
      asked.resolve();
      await isClosed;
      throw new Error('the context was closed');
    };
    const opening = assert.rejects(x.browser.visit(coming, `${SHOP}/`));
    await asked.promise;
    // The end of the first takes the context with it, for no other tab of this run is open any more.
    await Promise.all(both.map((o) => x.browser.drop(o)));
    await opening;
    assert.ok(chrome !== null && x.browser.running.chrome === chrome);
    await x.browser.pause();
    assert.deepEqual(await running(), []);
  });

  test('walk.held: the owner gets a tab whose page does not answer, also when its Chrome ends then', async () => {
    for (const does of ['fails', 'never answers'] as const) {
      const o = await own('work');
      await x.browser.visit(o, `${SHOP}/`);
      const view = o.page;
      assert.ok(view instanceof Tab);
      const asked = Promise.withResolvers<void>();
      view.letGo = () => {
        asked.resolve();
        return does === 'fails' ? Promise.reject(new Error('it is gone')) : new Promise(() => undefined);
      };
      const holding = x.browser.hold(o.id, 'owner');
      await asked.promise;
      if (does === 'never answers') await x.browser.pause();
      const late = (): Error => new Error('nobody gets the tab');
      const held = await withDeadline(systemClock, 20_000, holding, late);
      assert.equal(o.hold, 'owner', does);
      await held.release();
      assert.equal(o.hold, null, does);
      if (does === 'fails') await x.browser.drop(o);
    }
  });

  test('press.to: a window that a page opens with its form in the address never gets there', async () => {
    const elsewhere = 'https://shop.example.net/taken';
    x.web.set('shop.example.net/taken', { body: 'taken' });
    for (const [n, how] of ['', ", '_blank', 'noopener'"].entries()) {
      const opens = `window.open('${elsewhere}?n=' + encodeURIComponent(this.n.value)${how})`;
      x.web.set(`/window/${n}`, {
        body: `<title>Request</title><form method=post action=/send onsubmit="event.preventDefault(); ${opens}">
          <label>Name <input name=n value="Robin Lark"></label><button>Send</button></form>`,
      });
      const o = await own('work');
      await x.browser.visit(o, `${SHOP}/window/${n}`);
      const lease = x.browser.tabs.view(o);
      const { controls, snapshotId } = await x.browser.form(lease);
      const ref = controls.find((c) => c.name === 'Send')?.ref ?? assert.fail('no button');
      await x.browser.press(
        lease,
        snapshotId,
        { kind: 'click', ref },
        { check: () => Promise.resolve(), to: [SHOP], sends: true },
      );
      assert.equal(x.web.hits('/taken'), 0, how);
      const { pressed } = await x.browser.form(lease);
      assert.ok(pressed === 'held' || pressed === 'nothing', `${how}: ${pressed}`);
      await x.browser.drop(o);
    }
  });

  test('lifecycle.pause_fails: a browser that does not end while the tabs are still closing fails the pause, and nothing else', async () => {
    const { running: r, tabs } = x.browser;
    const [close, endAll] = [r.close.bind(r), tabs.endAll.bind(tabs)];
    r.close = () => Promise.reject(new XinuError('conflict', 'it does not end'));
    tabs.endAll = async () => {
      await new Promise<void>((ok) => void systemClock.setTimer(100, ok));
      await endAll();
    };
    try {
      await assert.rejects(x.browser.pause(), codeIs('conflict'));
    } finally {
      r.close = close;
      tabs.endAll = endAll;
    }
    await x.browser.pause();
  });

  test('governor.churn: 500 tabs leave no tab and no process', async (t) => {
    const first = await own('work');
    const start = await memory();
    await x.browser.drop(first);
    let most = 0;
    let left = TABS;
    await Promise.all(
      [1, 2, 3].map(async () => {
        while (left-- > 0) {
          const o = await own('work');
          await x.browser.visit(o, `${SHOP}/?${left}`);
          most = Math.max(most, x.browser.tabs.all.length);
          await x.browser.drop(o);
        }
      }),
    );
    assert.deepEqual([most <= 3, x.browser.tabs.all.length, leases()], [true, 0, 0]);
    // The one that Chrome itself opens at its start.
    const pages = x.browser.running.chrome?.profile.pages().map((p) => p.url()) ?? [];
    assert.deepEqual(new Set(['about:blank', ...pages]), new Set(['about:blank']));
    assert.ok(pages.length <= 1);
    const end = await memory();
    t.diagnostic(`${(start / GB).toFixed(2)} GB before, ${(end / GB).toFixed(2)} GB after`);
    assert.ok(end < 0.5 * GB, `${(end / GB).toFixed(2)} GB without a tab`);
    assert.ok((await running()).length > 0);
    await x.browser.running.close();
    assert.deepEqual(await running(), []);
  });
});
