import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { type TestContext, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import type { Page } from 'playwright-core';
import { ChromePages } from '../../src/browser/chrome-pages.ts';
import { browserModule } from '../../src/browser/module.ts';
import { LeftAlone } from '../../src/browser/page/left-alone.ts';
import type { Browser } from '../../src/browser/service.ts';
import type { PageView } from '../../src/browser/tabs.ts';
import { Fill, type FillOrder } from '../../src/credentials/fill.ts';
import type { XinuError } from '../../src/errors.ts';
import type { Helper } from '../../src/helper/client.ts';
import type { Clock } from '../../src/ports.ts';
import { type KnownWay, noteWay } from '../../src/vault/use/rows.ts';
import { watchedSites } from '../support/browser-lab.ts';
import { accountId } from '../support/policy-start.ts';
import { SPACE, account, webLab } from '../support/web-lab.ts';

const SHOP = 'https://shop.example.com';
const ADS = 'ads.example.net';
const USE = 'act_01JZ0000000000000000000001';
const WAY: KnownWay = { item: 'itm_1', version: 1, loginUrl: null, flow: [] };
const { signal } = new AbortController();

type Heard = (e: { isTrusted: boolean }) => void;
/** What a document has, for the function of ours that runs in it. It ends with the next one. */
interface Doc {
  isThere: boolean;
  heard: Map<string, Heard[]>;
}
const newDoc = (): Doc => ({ isThere: true, heard: new Map() });

/** The one thing that is played: what Chrome says of a page of the shop, in the words of its library. */
class Shown {
  /** Runs while the next page still loads. */
  whileOpening: () => void = () => undefined;
  /** Runs while it is looked whether the page asks for a login. */
  whileLooking: () => void = () => undefined;
  readonly others: string[] = ['about:blank'];
  readonly #context = Object.assign(new EventEmitter(), {
    pages: (): unknown[] => [this.page, ...this.others.map((url) => ({ url: () => url }))],
  });
  #doc = newDoc();
  #url = 'about:blank';
  #isClosed = false;
  readonly #frame = {
    page: (): unknown => this.page,
    // As in Chrome it is only the text of the function that gets there.
    evaluateHandle: (fn: () => unknown) => {
      const doc = this.#doc;
      const addEventListener = (name: string, does: Heard): void =>
        void doc.heard.set(name, [...(doc.heard.get(name) ?? []), does]);
      const made: unknown = runInNewContext(`(${String(fn)})()`, { addEventListener });
      return Promise.resolve({
        evaluate: (ask: (x: unknown) => unknown) =>
          doc.isThere ? Promise.resolve(ask(made)) : Promise.reject(new Error('the document is gone')),
      });
    },
  };
  readonly page = Object.assign(new EventEmitter(), {
    context: (): unknown => this.#context,
    frames: (): unknown[] => [this.#frame],
    url: () => this.#url,
    goto: (url: string) => {
      this.goes(url);
      return Promise.resolve(null);
    },
    isClosed: () => this.#isClosed,
    close: () => Promise.resolve(void (this.#isClosed = true)),
    bringToFront: () => Promise.resolve(),
  });

  /** What code asks Chrome itself. Each page of the shop has the form for a login, and the empty page has nothing. */
  readonly #guard = {
    frame: 'main',
    take: () => ({ refused: null }),
    session: {
      send: (what: string) => {
        const url = this.#url;
        const securityOrigin = new URL(url).origin;
        const frameTree = { frame: { id: 'main', url, securityOrigin, loaderId: url } };
        const form = {
          ...{ path: '/login', step: 'password', names: ['mail', 'pass'], fields: ['username', 'password'] },
          ...{ why: null, sent: false },
        };
        const said: Record<string, unknown> = {
          'Page.getFrameTree': { frameTree },
          'Page.createIsolatedWorld': { executionContextId: 1 },
          'Runtime.callFunctionOn': { result: { value: form } },
        };
        return Promise.resolve(said[what] ?? {});
      },
    },
  };

  /** Another document. */
  goes(url: string): void {
    this.#doc.isThere = false;
    [this.#doc, this.#url] = [newDoc(), url];
    if (url !== 'about:blank') this.asks(url);
    this.goesOn();
  }
  /** Another address, or another document, as the library tells of both. */
  goesOn(): void {
    this.page.emit('framenavigated', this.#frame);
  }
  asks(url: string, frame: unknown = this.#frame): void {
    this.#context.emit('request', { url: () => url, frame: () => frame });
  }
  asksElsewhere(): void {
    this.asks(`${SHOP}/session`, { page: () => ({}) });
  }
  opensWindow(): void {
    this.#context.emit('page', {});
  }
  opensSocket(): void {
    this.page.emit('websocket', {});
  }
  touch(name: string, isTrusted = true): void {
    for (const does of this.#doc.heard.get(name) ?? []) does({ isTrusted });
  }

  view(clock: Clock): PageView {
    const { page } = this;
    const view = {
      ...{ page, origin: SHOP, url: `${SHOP}/`, guard: this.#guard },
      open: (url: string) => {
        this.goes(url);
        this.whileOpening();
        return Promise.resolve();
      },
      asksToSignIn: () => {
        this.whileLooking();
        return Promise.resolve(null);
      },
      watched: () => LeftAlone.begin(page as unknown as Page, { clock, isOfAds: (host) => host === ADS }),
    };
    return view as unknown as PageView;
  }
}

/** The tab of a run for a shop that shows no name and where nobody has signed in yet. It has no page. */
async function atShop(t: TestContext) {
  const { p } = await webLab(t, {
    wire: (h) => {
      h.provide('helper', { call: () => Promise.resolve(null) } as unknown as Helper);
      h.provide('siteConnections', watchedSites(h));
    },
    more: (root, web) => [browserModule({ folder: root, ca: web.ca, app: () => '/no/Chrome.app' })],
  });
  const browser = p.port('browser') as Browser;
  const w = await p.atWork();
  const id = accountId('club');
  account(p, id, 'site', { state: 'needs_sign_in', config: { signInUrl: `${SHOP}/login`, identity: {} } });
  p.tx((tx) => {
    tx.prepare('UPDATE accounts SET origin_url = ? WHERE id = ?').run([SHOP, id]);
  });
  p.item('thing_setting', `browser.account.${id}`, ['primary']);
  await browser.begin();
  const about = { runId: w.run.id, space: SPACE, as: { account: id }, chrome: id };
  const tab = await browser.tabs.lease(about, { wait: false, signal });
  const site = browser.siteFor(id, { runId: w.run.id, space: SPACE, signingIn: true });
  return { p, browser, w, id, tab, site };
}

/**
 * The first sign-in at a shop that shows no name. The vault has typed a login there, the real browser hands the page to the
 * owner, something happens, and they say "Done". Gives what is known of the account after that.
 */
async function afterDone(
  t: TestContext,
  happens: (s: Shown) => void = () => undefined,
  { before = () => undefined, typed = USE }: { before?: (s: Shown) => void; typed?: string } = {},
): Promise<{ kept?: unknown; tried?: unknown }> {
  const { p, browser, w, id, tab, site } = await atShop(t);
  p.tx((tx) => {
    noteWay(tx, id, 'tried', { ...WAY, binding: 1, attempt: USE });
  });
  const shown = new Shown();
  [tab.page, tab.typed] = [shown.view(p.clock), typed];
  before(shown);
  await browser.bySignIn(tab, site, signal);
  happens(shown);
  assert.equal(await browser.challenges.look(tab.id, { asked: 'owner' }), true, 'they are signed in');
  const [row] = p.read((r) => r.prepare('SELECT state, config FROM accounts WHERE id = ?').all([id]));
  assert.equal(row?.['state'], 'ok');
  await w.end();
  return JSON.parse(String(row?.['config'])) as { kept?: unknown; tried?: unknown };
}

test('typed.left_alone: "Done" makes the login known that the vault has typed, while nobody has touched the page', async (t) => {
  const quiet: [string, (s: Shown) => void][] = [
    ['nothing happens', () => undefined],
    ['a script of the page makes up a click', (s) => s.touch('click', false)],
    ['the page counts its visitors', (s) => s.asks(`https://${ADS}/count`)],
  ];
  for (const [what, happens] of quiet) {
    const { kept, tried } = await afterDone(t, happens);
    assert.deepEqual([kept, tried], [WAY, undefined], what);
  }
});

test('typed.switched: where somebody else can be signed in by now, without another page, the login of the vault is not known', async (t) => {
  const changes: [string, (s: Shown) => void][] = [
    [
      'the owner takes another account in the page',
      (s) => {
        s.touch('click');
        s.asks(`${SHOP}/switch`);
      },
    ],
    ['a hand is enough', (s) => s.touch('pointerdown')],
    ['a key is enough', (s) => s.touch('keydown')],
    ['the site asks for something by itself', (s) => s.asks(`${SHOP}/switch`)],
    ['the page writes another address', (s) => s.goesOn()],
    ['another page is loaded', (s) => s.goes(`${SHOP}/`)],
    ['a window opens', (s) => s.opensWindow()],
    ['a socket opens', (s) => s.opensSocket()],
    ['another page of this profile asks', (s) => s.asksElsewhere()],
  ];
  for (const [what, happens] of changes) {
    const { kept, tried } = await afterDone(t, happens);
    assert.deepEqual([kept, tried], [undefined, undefined], what);
  }
});

test('typed.while_it_loads: a hand, a second document, another page or a socket is noticed before the page is ready, too', async (t) => {
  const early: [string, (s: Shown) => void][] = [
    ['a hand', (s) => void (s.whileOpening = () => s.touch('click'))],
    ['a document in between', (s) => void (s.whileOpening = () => s.goes(`${SHOP}/home`))],
    ['another page is open already', (s) => void s.others.push(`${SHOP}/account`)],
    ['a socket that stays open', (s) => void (s.whileOpening = () => s.opensSocket())],
  ];
  for (const [what, before] of early) {
    const { kept, tried } = await afterDone(t, undefined, { before });
    assert.deepEqual([kept, tried], [undefined, undefined], what);
  }
});

test('typed.while_it_looks: who signs in while "Done" is being checked is not the one whom the vault has signed in', async (t) => {
  const { kept, tried } = await afterDone(t, (s) => {
    s.whileLooking = () => s.asks(`${SHOP}/switch`);
  });
  assert.deepEqual([kept, tried], [undefined, undefined], 'somebody else is there by the end of the look');
});

test('typed.which_use: the word of the owner is about the use that typed in this tab, and about no other', async (t) => {
  const { kept, tried } = await afterDone(t, undefined, { typed: 'act_01JZ0000000000000000000002' });
  assert.deepEqual([kept, tried], [undefined, undefined], 'another use has typed it');
});

test('typed.first_page: the login of the vault gets a page where the tab has none yet, and only when it is led there', async (t) => {
  const { p, browser, w, tab, site } = await atShop(t);
  const shown = new Shown();
  const made = t.mock.method(ChromePages.prototype, 'make', () => Promise.resolve(shown.view(p.clock)));
  const asked: string[] = [];
  const order: FillOrder = {
    ...{ tab, site, address: site.signInUrl, flow: null },
    release: (fields) => {
      asked.push(`${shown.page.url()} ${fields.join()}`);
      return Promise.resolve({ refused: 'denied' });
    },
  };
  const fill = new Fill({ browser, clock: p.clock });
  const goes = (o: FillOrder): Promise<unknown> => fill.run(o).catch((e: unknown) => (e as XinuError).code);

  // The owner signed for a page that they had in front of them, and that one is gone.
  assert.equal(await goes(order), 'not_found');
  assert.deepEqual([made.mock.callCount(), tab.hold, asked], [0, null, []]);

  const went = await goes({ ...order, opens: true });
  assert.deepEqual(asked, [`${SHOP}/login username,password`], 'the vault is asked at the form of the site');
  assert.deepEqual([went, made.mock.callCount()], [{ result: { ok: false, reason: 'denied' } }, 1]);
  assert.equal(tab.hold, null);
  await w.end();
});
