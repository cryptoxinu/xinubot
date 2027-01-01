import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Browser } from '../../src/browser/service.ts';
import type { PageView } from '../../src/browser/tabs.ts';
import type { RawBill } from '../../src/checkout/bill-in-page.ts';
import { ChromeTill } from '../../src/checkout/till.ts';
import { systemClock } from '../../src/clock.ts';
import { CODE, NUMBER, type PayLab, buys, linked, mug, payLab } from '../support/checkout-lab.ts';
import { says } from '../support/vault-use-lab.ts';

/**
 * The till that ships, at a page that the test plays: what is typed there, and when, is decided by the code that a real
 * Chrome gets (`daemon.chrome.test.ts`), so this runs where there is none.
 */
class PlayedChrome {
  bill: RawBill = mug();
  button = 'Place order';
  /** Each field into which something was typed. */
  readonly typed: [field: string, value: string][] = [];
  presses = 0;
  /** The site for which a code of the owner was typed in this tab, and how often a picture was made of it. */
  codeAt: string | null = null;
  pictures = 0;
  /** Runs when a field has what was typed. */
  onTyped: () => void = () => undefined;
  readonly #values = new Map<string, string>();
  readonly #main = { url: () => this.bill.origin };

  #controls(): unknown[] {
    if (this.presses > 0) return [];
    const { origin } = this.bill;
    const field = (ref: string, token: string): unknown => ({
      ...{ ref, class: 'other' },
      known: {
        ...{ facts: { origin }, line: { name: ref, states: [], role: 'textbox' } },
        raw: {
          ...{ tag: 'input', inputType: 'text', isChecked: false, name: ref, visibleText: '', value: '' },
          ask: { token, label: ref, own: '', isFilled: (this.#values.get(ref) ?? '') !== '' },
        },
      },
    });
    const line = { name: this.button, states: [], role: 'button' };
    return [
      ...[field('number', 'cc-number'), field('expiry', 'cc-exp'), field('code', 'cc-csc')],
      { ref: 'pay', class: 'order', known: { facts: { origin }, line, raw: null } },
    ];
  }
  #at(ref: string): unknown {
    const main = this.#main;
    return {
      elementHandle: () =>
        Promise.resolve({ ownerFrame: () => Promise.resolve(main), dispose: () => Promise.resolve() }),
      evaluate: () => Promise.resolve(-1),
      fill: (value: string) => {
        this.#values.set(ref, value);
        if (value !== '') this.typed.push([ref, value]);
        return Promise.resolve();
      },
      pressSequentially: (value: string) => {
        this.#values.set(ref, value);
        this.typed.push([ref, value]);
        this.onTyped();
        return Promise.resolve();
      },
      inputValue: () => Promise.resolve(this.#values.get(ref) ?? ''),
    };
  }
  /** What Chrome says to `LoginPage`. */
  #send(method: string): unknown {
    const { origin, path } = this.bill;
    const frame = { id: 'main', loaderId: 'doc', url: origin + path, securityOrigin: origin };
    const said: Record<string, unknown> = {
      'Page.getFrameTree': { frameTree: { frame } },
      'Page.createIsolatedWorld': { executionContextId: 1 },
      'Runtime.callFunctionOn': { result: { value: structuredClone(this.bill) } },
      'DOMSnapshot.captureSnapshot': { strings: [], documents: [] },
    };
    return said[method] ?? {};
  }

  browser(): Browser {
    const isAt = (): string => this.bill.origin;
    const page = {
      get origin() {
        return isAt();
      },
      guard: { session: { send: (method: string) => Promise.resolve(this.#send(method)) }, frame: 'main' },
      page: {
        getByRef: (ref: string) => this.#at(ref),
        mainFrame: () => this.#main,
        frames: () => [this.#main],
      },
      controls: () => this.#controls(),
      form: () =>
        Promise.resolve({
          ...{ snapshotId: 's1', said: [], origin: this.bill.origin },
          text: this.presses > 0 ? 'Thank you for your order.\nOrder number: A-10294' : this.bill.text,
        }),
      act: async (_id: string, _act: unknown, _none: unknown, again: () => Promise<void>) => {
        await again();
        this.presses += 1;
      },
      print: () => {
        this.pictures += 1;
        return Promise.resolve(null);
      },
    } as unknown as PageView;
    const tab = { id: 'tab_1', as: 'public', hold: null, keepsOut: null, codeAt: this.codeAt };
    const does = <T>(_tab: unknown, act: (p: PageView) => Promise<T>): Promise<T> => act(page);
    const done = (): Promise<void> => Promise.resolve();
    return {
      ...{ tabs: { get: () => tab }, readBy: does, inDark: does, readBySignIn: does },
      ...{ darken: done, drop: done, lighten: () => undefined },
    } as unknown as Browser;
  }
}

/** Pays at the played page. `released` runs when the vault has given the card, and nothing is typed yet. */
async function pays(
  t: TestContext,
  chrome: PlayedChrome,
  released: () => void = () => undefined,
): Promise<PayLab> {
  const till = new ChromeTill({ browser: () => chrome.browser(), clock: systemClock });
  const x = await payLab(t, [buys(), says('That is all.')], { till });
  await x.keepCard();
  const run = (await x.d.phone.send(await x.d.thread(), 'Buy the blue mug that is in my cart.'))[
    'runId'
  ] as string;
  assert.equal(await x.d.settled(run), 'needs_owner', x.heard().slice(-600));
  assert.deepEqual(chrome.typed, [], 'nothing before the yes');
  const { releases } = x.d.mac.vault;
  const release = releases.release.bind(releases);
  t.mock.method(releases, 'release', (p: Parameters<typeof release>[0]) => {
    const given = release(p);
    released();
    return given;
  });
  await x.allow();
  assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', x.d.lines.slice(-6).join(''));
  assert.deepEqual(
    x.d.mac.vault.releases.asked.map((a) => a.how),
    ['given'],
    'the vault did give the card',
  );
  return x;
}
const TYPED = [
  ['number', NUMBER.replaceAll(' ', '')],
  ['expiry', '04/31'],
  ['code', CODE],
];
const states = (x: PayLab): unknown[] => x.purchases().map((p) => p['state']);

test('till.same: a page that stays as it was allowed gets the card once and one press', async (t) => {
  const chrome = new PlayedChrome();
  const x = await pays(t, chrome);
  assert.deepEqual([chrome.typed, chrome.presses, states(x)], [TYPED, 1, ['paid']]);
  assert.match(x.heard(), /A-10294/);
  assert.equal(chrome.pictures, 1);
});

test('till.code: where a code of the owner was typed the purchase is kept without a picture of the page', async (t) => {
  const chrome = new PlayedChrome();
  chrome.codeAt = chrome.bill.origin;
  const x = await pays(t, chrome);
  assert.deepEqual([chrome.presses, states(x)], [1, ['paid']]);
  assert.equal(chrome.pictures, 0);
});

const CHANGES: [string, (c: PlayedChrome) => void][] = [
  ['the sum', (c) => (c.bill = mug('Blue mug', 19.5))],
  ['the thing', (c) => (c.bill = mug('Red mug'))],
  ['where it goes', (c) => (c.bill = { ...mug(), delivery: 'Somebody Else, 2 Sample Street' })],
  ['the address of the page', (c) => (c.bill = { ...mug(), path: '/checkout?order=another' })],
  ['the shop', (c) => (c.bill = { ...mug(), origin: 'https://www.example.org' })],
  ['the shop, for the page of a payment service,', (c) => (c.bill = linked('https://buy.stripe.com'))],
  ['the button', (c) => (c.button = 'Subscribe')],
];
for (const [what, change] of CHANGES)
  test(`till.released: ${what} changes while the vault gives the card, and not one field is typed into`, async (t) => {
    const chrome = new PlayedChrome();
    const x = await pays(t, chrome, () => {
      change(chrome);
    });
    assert.deepEqual([chrome.typed, chrome.presses, states(x)], [[], 0, ['released']]);
    assert.match(x.heard(), /Nothing was paid/);
  });

test('till.between: a page that changes after the number gets no more of the card and no press', async (t) => {
  const chrome = new PlayedChrome();
  chrome.onTyped = () => (chrome.bill = mug('Blue mug', 19.5));
  const x = await pays(t, chrome);
  assert.deepEqual([chrome.typed, chrome.presses, states(x)], [TYPED.slice(0, 1), 0, ['released']]);
});
