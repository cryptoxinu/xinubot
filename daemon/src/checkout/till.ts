import type { Browser } from '../browser/service.ts';
import { NO_PICTURE, type OpenTab, type PageView, requireNoCode } from '../browser/tabs.ts';
import { LoginPage, isTraced } from '../browser/page/login.ts';
import { tells } from '../credentials/fill.ts';
import { EffectNotApplied } from '../engine/types.ts';
import { isProvedUndone } from '../errands/fill.ts';
import { XinuError } from '../errors.ts';
import { type PageLine, linesOf } from '../tasks/lookup/page.ts';
import type { Clock } from '../ports.ts';
import type { Fields } from '../vault/use/give.ts';
import { type RawBill, readBill } from './bill-in-page.ts';
import { type CardField, type CardPart, type NoFields, cardFields, valueFor } from './fields.ts';
import { currencyCodes } from './money.ts';
import { ordersOf, ticked } from './buttons.ts';
import { accountLink, ordersLink } from './orders.ts';
import { type Said, isBankCheck, isDeclined, isPlaced, ordersStill, saidOf } from './said.ts';

/** The last page of a shop, as it is now. */
export interface Reading {
  page: RawBill;
  /** The buttons that order or pay, by their words. */
  buttons: string[];
  /** What the page asks for of a card, or why code cannot type it there. */
  fields: { parts: CardPart[]; isNamed: boolean } | { why: NoFields };
  /** Boxes with a tick that would keep the card, make an account or bring mail. */
  boxes: string[];
}
export interface PayOrder {
  runId: string;
  tab: string;
  /** Its words, as they stand on the page and in what was allowed. */
  button: string;
  signal: AbortSignal;
  /** Throws when it is not the purchase any more that was allowed. */
  same(now: Reading): void;
  /** The values of the card, asked for once. */
  open(parts: readonly CardPart[]): Promise<Fields>;
  /** They stand in the page. */
  filled(): void;
  /** Right before the one press. When it throws, nothing is pressed. */
  sending(): void;
}
export interface Paid {
  state: 'paid' | 'failed' | 'unknown';
  /** The number that the shop gave. */
  ref?: string;
  /** A picture of the page that says so, when it shows nothing of the card and no code was typed in its tab. */
  picture?: { bytes: Uint8Array; mediaType: string };
}
/** The page of the shop, for the one module that pays there. A test plays one. */
export interface Till {
  read(o: { runId: string; tab: string; signal: AbortSignal }): Promise<Reading>;
  /** It throws only where nothing was pressed. */
  pay(o: PayOrder): Promise<Paid>;
  /** The connection of the site in this tab. Null: nobody is signed in there. */
  accountIn(o: { runId: string; tab: string }): string | null;
  /** The shop's own page of orders, for whoever is signed in with this connection. It opens pages and presses nothing. */
  orders(o: { account: string; space: string; signal: AbortSignal }): Promise<OrdersPage>;
}
/** Why nobody has seen it: `none` is a shop without a link to such a page. */
export type OrdersPage = { lines: PageLine[]; isCut: boolean } | { why: 'signed_out' | 'none' | 'busy' };

const ANSWER_MS = 60_000;
const BANK_MS = 10 * 60_000;
const LOOK_MS = 500;
/** So many looks in a row find the page of somebody else before the owner is asked. */
const BANK_LOOKS = 4;
const TYPE_MS = 15_000;
const BANK_ASKS = 'Your bank wants you to confirm this payment';

const changed = (): XinuError =>
  new XinuError(
    'conflict',
    'the page is not what it was when this was allowed. Nothing was paid: look at it again',
  );

export class ChromeTill implements Till {
  readonly #browser: () => Browser;
  readonly #clock: Clock;
  readonly #listed: readonly string[] | undefined;

  constructor(o: { browser: () => Browser; clock: Clock; listed?: readonly string[] }) {
    [this.#browser, this.#clock, this.#listed] = [o.browser, o.clock, o.listed];
  }

  read({ runId, tab, signal }: { runId: string; tab: string; signal: AbortSignal }): Promise<Reading> {
    const browser = this.#browser();
    return browser.readBy(browser.tabs.get(tab, runId), (page) => this.#look(page), signal);
  }

  async #look(page: PageView): Promise<Reading> {
    await page.form();
    const bill = await new LoginPage(page, this.#clock).read(readBill, { codes: currencyCodes() });
    const found = await cardFields(page, this.#listed);
    return {
      page: bill,
      buttons: [...new Set(ordersOf(page, true).map((b) => b.name))],
      fields:
        'why' in found
          ? found
          : {
              parts: found.map((f) => f.is),
              isNamed: !found.some((f) => f.is === 'name' && !f.isFilled),
            },
      boxes: ticked(page).map((b) => b.name),
    };
  }

  accountIn({ runId, tab }: { runId: string; tab: string }): string | null {
    const { as } = this.#browser().tabs.get(tab, runId);
    return as === 'public' ? null : as.account;
  }

  async orders(o: { account: string; space: string; signal: AbortSignal }): Promise<OrdersPage> {
    const { account, space, signal } = o;
    const browser = this.#browser();
    let tab: OpenTab | null = null;
    try {
      const { origin } = browser.siteFor(account, { runId: null, space });
      // Whoever has the browser now is not disturbed for it, as it is looked at again later.
      tab = await browser.take({ runId: null, space, as: { account } }, { wait: false, signal });
      let seen = await browser.visit(tab, `${origin}/`, { signal });
      let to = ordersLink(linesOf(seen.outline), seen.url);
      const through = to === null ? accountLink(linesOf(seen.outline), seen.url) : null;
      if (through !== null) {
        seen = await browser.visit(tab, through, { signal });
        to = ordersLink(linesOf(seen.outline), seen.url);
      }
      if (to === null) return { why: 'none' };
      const { outline, truncated } = await browser.visit(tab, to, { signal });
      return { lines: linesOf(outline), isCut: truncated };
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      return { why: e.code === 'needs_sign_in' || e.code === 'not_found' ? 'signed_out' : 'busy' };
    } finally {
      if (tab !== null) await browser.drop(tab).catch(() => undefined);
    }
  }

  async pay(o: PayOrder): Promise<Paid> {
    const browser = this.#browser();
    const tab = browser.tabs.get(o.tab, o.runId);
    if (isTraced())
      throw new XinuError('tool_failed', 'the browser writes down what is typed, so no card goes there');
    await browser.darken(tab);
    return new Payment(browser, this.#clock, tab, o, (page) => this.#look(page), this.#listed).run();
  }
}

/** One payment, from the dark to the light. */
class Payment {
  readonly #browser: Browser;
  readonly #clock: Clock;
  readonly #tab: OpenTab;
  readonly #o: PayOrder;
  readonly #look: (page: PageView) => Promise<Reading>;
  readonly #listed: readonly string[] | undefined;
  #secrets: string[] = [];
  #destinations: string[] = [];
  #isPressed = false;
  #isDark = true;
  #last: Reading | null = null;

  constructor(
    browser: Browser,
    clock: Clock,
    tab: OpenTab,
    o: PayOrder,
    look: (page: PageView) => Promise<Reading>,
    listed: readonly string[] | undefined,
  ) {
    [this.#browser, this.#clock, this.#tab, this.#o, this.#look, this.#listed] = [
      browser,
      clock,
      tab,
      o,
      look,
      listed,
    ];
  }

  async run(): Promise<Paid> {
    let paid: Paid = { state: 'unknown' };
    try {
      const shop = await this.#fill();
      const before = await this.#in((page) => saidOf(page, shop));
      if (!(await this.#press())) {
        paid = { state: 'failed' };
        return paid;
      }
      paid = await this.#answer(shop, before);
      return paid;
    } catch (e) {
      // Whatever broke after the press, nobody can say that it was not paid.
      if (this.#isPressed) return paid;
      if (e instanceof XinuError || e instanceof EffectNotApplied) throw e;
      // What went wrong in the page could name what was typed there.
      throw new XinuError('tool_failed', 'the card could not be typed on this page. Nothing was paid');
    } finally {
      await this.#end();
    }
  }

  #in<T>(act: (page: PageView) => Promise<T>): Promise<T> {
    return this.#isDark ? this.#browser.inDark(this.#tab, act) : this.#browser.readBySignIn(this.#tab, act);
  }
  #requireGoing(): void {
    if (this.#o.signal.aborted) throw new EffectNotApplied();
  }

  /** Everything up to the press, and gives the origin of the shop. */
  async #fill(): Promise<string> {
    const first = await this.#in(this.#look);
    this.#o.same(first);
    if (first.boxes.length > 0) await this.#in((page) => this.#untick(page));
    const wanted = 'why' in first.fields ? [] : first.fields.parts;
    if (wanted.length === 0) throw changed();
    this.#requireGoing();
    const card = await this.#o.open(wanted);
    const number = (card.get('number') ?? '').replace(/\D/g, '');
    const code = card.get('code') ?? '';
    const parts = number.match(/.{1,4}/g) ?? [];
    this.#secrets = [number, parts.join(' '), parts.join('-')].filter((x) => x.length >= 8);
    this.#tab.keepsOut = (url) =>
      [number, code].some((s) => s.length >= 8 && url.href.replaceAll(/[+ -]|%20/g, '').includes(s));
    await this.#in(async (page) => {
      // The vault took its time, and the page can be another one by now.
      this.#last = await this.#look(page);
      this.#o.same(this.#last);
      const fields = await cardFields(page, this.#listed);
      if ('why' in fields) throw changed();
      // Only the shop and the listed service frames where this card is actually entered.
      this.#destinations = [
        ...new Set([page.origin, ...fields.flatMap((f) => (f.is === 'name' ? [] : (f.origin ?? [])))]),
      ];
      for (const f of fields) {
        if (f.is === 'name') continue;
        await this.#requireSameBill(page);
        await this.#type(page, f, card);
      }
    });
    this.#o.filled();
    return first.page.origin;
  }

  async #untick(page: PageView): Promise<void> {
    for (const { name } of ticked(page)) {
      const { snapshotId } = await page.form();
      const box = ticked(page).find((b) => b.name === name);
      if (box !== undefined)
        await page.act(snapshotId, { kind: 'click', ref: box.ref }, [], undefined, { to: [page.origin] });
    }
    await page.form();
    if (ticked(page).length > 0)
      throw new XinuError(
        'conflict',
        'a box that keeps the card or makes an account could not be left without a tick. Nothing was paid',
      );
  }

  async #type(page: PageView, f: CardField, card: Fields): Promise<void> {
    const values = valueFor(f, card);
    const [value = ''] = values ?? [];
    if (values === null || value === '')
      throw new XinuError(
        'invalid_argument',
        `the card in the vault has no ${f.is === 'code' ? 'security code' : f.is}, which this page asks for. Nothing was paid`,
      );
    const at = page.page.getByRef(f.ref);
    if (f.isList) {
      const read = ((e: { options: ArrayLike<{ value: string; text: string }> }) =>
        Array.from(e.options, (x) => [x.value, x.text])) as unknown as (e: unknown) => string[][];
      const entries = await at.evaluate(read, undefined, { timeout: TYPE_MS });
      const fits = (x: string): boolean =>
        values.some((v) => x.trim().toLowerCase() === v) ||
        values.some((v) => new RegExp(`^${v}\\b`, 'i').test(x.trim()));
      const entry = entries.find((all) => all.some(fits));
      if (entry?.[0] === undefined)
        throw new XinuError(
          'tool_failed',
          'the date of the card is in no list of this page. Nothing was paid',
        );
      await at.selectOption(entry[0], { timeout: TYPE_MS });
      return;
    }
    await at.fill('', { timeout: TYPE_MS });
    await at.pressSequentially(value, { timeout: TYPE_MS, delay: 15 });
    const digits = (s: string): string => s.replace(/\D/g, '');
    const now = digits(await at.inputValue({ timeout: TYPE_MS }));
    const isIn =
      now === digits(value) ||
      (f.is === 'expiry' &&
        now.length === 4 &&
        digits(value).endsWith(now.slice(2)) &&
        digits(value).startsWith(now.slice(0, 2)));
    if (!isIn)
      throw new XinuError(
        'tool_failed',
        'a field of the page did not take the card as it is. Nothing was paid',
      );
  }

  /** The one press. False: it is proved that the page was not given it. */
  async #press(): Promise<boolean> {
    return this.#in(async (page) => {
      this.#last = await this.#look(page);
      this.#o.same(this.#last);
      // One can come with the fields that were filled in.
      if (this.#last.boxes.length > 0) await this.#untick(page);
      const { snapshotId } = await page.form();
      const button = ordersOf(page).find((b) => b.name === this.#o.button);
      if (button === undefined) throw changed();
      const again = async (): Promise<void> => {
        // It can be asked more than once, for as long as something lies over the button.
        await this.#requireSameBill(page);
        if (this.#isPressed) return;
        this.#o.sending();
        this.#isPressed = true;
      };
      let askedBank = false;
      try {
        await page.act(snapshotId, { kind: 'click', ref: button.ref }, [], again, {
          to: this.#destinations,
          sends: true,
          bankCheck: (body) => {
            if (askedBank || !this.#isPressed || this.#o.signal.aborted || !isBankCheck(body)) return false;
            askedBank = true;
            return true;
          },
          signal: this.#o.signal,
        });
      } catch (e) {
        if (!this.#isPressed) throw e;
        if (isProvedUndone(e)) return false;
      }
      return true;
    });
  }
  /** Right before something is typed or pressed: the address and the bill are still what was allowed. */
  async #requireSameBill(page: PageView): Promise<void> {
    const bill = await new LoginPage(page, this.#clock).read(readBill, { codes: currencyCodes() });
    this.#requireGoing();
    if (this.#last === null) throw changed();
    this.#o.same({ ...this.#last, page: bill });
  }

  /** What the shop says to it. The bank's own question is the owner's, and the clock waits for them. */
  async #answer(shop: string, before: Said): Promise<Paid> {
    let end = this.#clock.elapsed() + ANSWER_MS;
    let hasAsked = false;
    let atBank = 0;
    for (;;) {
      const now = await this.#in((page) => saidOf(page, shop)).catch(() => null);
      if (now !== null && isPlaced(now, before) && !ordersStill(now, this.#o.button))
        return this.#placed(now);
      if (now !== null && isDeclined(now, before)) return { state: 'failed' };
      // Many a service leads through a page of its own that goes on by itself.
      atBank = now?.isBank === true ? atBank + 1 : 0;
      if (atBank >= BANK_LOOKS && !hasAsked) {
        hasAsked = true;
        await this.#byOwner(shop, before);
        end = this.#clock.elapsed() + ANSWER_MS;
        continue;
      }
      if (this.#clock.elapsed() >= end || this.#o.signal.aborted) return { state: 'unknown' };
      await new Promise<void>((done) => void this.#clock.setTimer(LOOK_MS, done));
    }
  }
  async #placed(now: Said): Promise<Paid> {
    const picture = await this.#in(async (page) => {
      requireNoCode(this.#tab, NO_PICTURE);
      const held = await new LoginPage(page, this.#clock).everything();
      return tells(held, this.#secrets) ? null : page.print();
    }).catch(() => null);
    return {
      state: 'paid',
      ...(now.ref === null ? {} : { ref: now.ref }),
      ...(picture === null ? {} : { picture }),
    };
  }

  /** The owner has the tab until the bank is content, or gives up on it. The bot has it at no time. */
  async #byOwner(shop: string, before: Said): Promise<void> {
    this.#browser.lighten(this.#tab, 'owner_sign_in');
    this.#isDark = false;
    const until = this.#clock.now() + BANK_MS;
    const isOver = async (): Promise<boolean> => {
      const now = await this.#in((page) => saidOf(page, shop));
      return isPlaced(now, before) || isDeclined(now, before) || !now.isBank;
    };
    await this.#browser.showChallenge(this.#tab, { until, reason: BANK_ASKS, isOver }).catch(() => undefined);
    await this.#browser.darken(this.#tab);
    this.#isDark = true;
  }

  /** Nothing of the card stays in the page, or the page goes. */
  async #end(): Promise<void> {
    try {
      if (this.#secrets.length > 0) {
        const isClean = await this.#in(async (page) => {
          await page.form();
          const fields = await cardFields(page, this.#listed);
          if (!('why' in fields))
            for (const f of fields)
              if (!f.isList && f.is !== 'name')
                await page.page.getByRef(f.ref).fill('', { timeout: TYPE_MS });
          const login = new LoginPage(page, this.#clock);
          const isLeft = tells(await login.everything(), this.#secrets);
          await login.forgetWay();
          return !isLeft;
        });
        if (!isClean) throw new Error('left');
      }
      if (!this.#isDark) throw new Error('not held');
      this.#browser.lighten(this.#tab, null);
    } catch {
      // Nobody can say what stands there now, so nobody gets it.
      await this.#browser.drop(this.#tab).catch(() => undefined);
    } finally {
      this.#secrets = [];
    }
  }
}
