import { createHash } from 'node:crypto';
import type { Browser } from '../browser/service.ts';
import type { Seen, Site } from '../browser/sites.ts';
import { NO_PAGE, type OpenTab, type PageView } from '../browser/tabs.ts';
import type { SignInFailure, SignInResult } from '../browser/types.ts';
import { type LoginField, LoginPage, type LoginSeen, isTraced } from '../browser/page/login.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';

/** Rule 22: a name, a password and a code, each on a page of its own. */
const MOST_PAGES = 3;
/** So long a value may be in this process between the first page and the last. */
const HOLDS_MS = 60_000;
/** A shorter one is a part of many longer words by chance, so it counts only as a word of its own. */
const LEAST_TELLING = 8;
/** The same for an address, where nothing is by chance but what is very short. */
const LEAST_KEPT_OUT = 4;

/** Values on their way into a page: bytes, which `wipe` overwrites. */
export interface Released {
  fields: { name: LoginField; value: Uint8Array }[];
  wipe(): void;
}
/**
 * One page of a sign-in that worked: a digest of its path and of how the site calls its fields. It is enough to know the page
 * again, and a path can carry a secret as well.
 */
export type FlowStep = string;
export const stepOf = (path: string, names: readonly string[]): FlowStep =>
  createHash('sha256')
    .update(JSON.stringify([path, names]))
    .digest('hex');
export interface FillOrder {
  tab: OpenTab;
  site: Site;
  /** The one address where this login may be typed: the one that is stored, or that the owner has just signed. */
  address: string;
  /** The tab may be led there first. Not where the owner has signed for the page that they had in front of them. */
  opens?: true;
  /** Nobody is there: each page has to be the one of the last time (rule 24). Null: the owner stands at the sheet. */
  flow: readonly FlowStep[] | null;
  /** From `open`, when the owner types the login meanwhile. Without it the tab goes dark now. */
  dark?: Dark;
  /** The one document that may be typed into first: the one that the owner had in front of them. */
  document?: string;
  /** Why it may not go on, asked after every wait and right before a value goes into the page. */
  halted?(): SignInFailure | null;
  /** Called right before the one call that types a password or a code. When it throws, none is typed. */
  sending?(): void;
  /** What came of it, before anybody gets the tab back. */
  over?(done: Filled): void;
  /** Asked for once, when the page was looked at and nobody else sees it any more. */
  release(fields: readonly LoginField[]): Promise<Released | { refused: SignInFailure }>;
}
/** A tab that nobody sees and nobody acts in, and whose it was before. */
export interface Dark {
  back: 'owner_sign_in' | null;
}
/** What `open` found. */
export interface Opened {
  dark: Dark;
  address: string;
  document: string;
  /** What the page asks for, and what the owner may be asked for later in the same sign-in. */
  fields: LoginField[];
  close(): void;
}
export type Filled =
  /** `seen`: who is signed in. It is noted nowhere yet: whoever has the attempt does that with its end. */
  | { result: SignInResult & { ok: true }; flow: FlowStep[]; seen: Seen }
  /** The site shows no name and asks for no login any more. The owner says whether it is them. */
  | { result: { ok: false; reason: 'to_confirm' }; flow: FlowStep[] }
  | { result: SignInResult & { ok: false } }
  /** The site wants a code. The tab stays dark until one comes or `giveUp` is called. */
  | {
      result: { ok: false; reason: 'needs_code' };
      code(release: () => Promise<Released | { refused: SignInFailure }>): Promise<Filled>;
      giveUp(): Promise<void>;
    };

export interface FillParts {
  browser: Browser;
  clock: Clock;
}

const no = (reason: SignInFailure): { result: { ok: false; reason: SignInFailure } } => ({
  result: { ok: false, reason },
});

/**
 * Types a login into the one page that it belongs to, and is the only code of the daemon that holds one (L18a, rules 12
 * to 28). What it gives back is an outcome and how the site calls its fields, never a value, a text or an address.
 */
export class Fill {
  readonly #p: FillParts;
  constructor(p: FillParts) {
    this.#p = p;
  }

  /** Whether this page would be typed into, before anybody is asked for anything (rule 13). */
  async check(tab: OpenTab, address: string): Promise<SignInFailure | null> {
    const { origin, pathname } = new URL(address);
    const read = (page: PageView): Promise<LoginSeen> => this.#page(page).look(origin, pathname, true);
    return (await this.#p.browser.readBySignIn(tab, read)).why;
  }

  /**
   * Before the owner types a login: the tab goes dark, and the page that is there is looked at once (rules 6, 13 and 15).
   * `address` is what they sign for. `close` gives the tab back when nothing comes of it.
   */
  async open(tab: OpenTab, site: Site): Promise<{ why: SignInFailure } | Opened> {
    const { browser } = this.#p;
    // The owner has another window in front of them, and this one is not the page that they mean.
    if (tab.above.length > 0) return { why: 'needs_owner' };
    const dark = await this.#darken(tab);
    if (dark === null) return { why: 'unsafe_page' };
    const close = (): void => {
      browser.lighten(tab, dark.back);
    };
    try {
      const seen = await this.again(tab, site);
      if (!('why' in seen)) return { ...seen, dark, close };
      close();
      return seen;
    } catch (e) {
      close();
      throw e;
    }
  }
  /** The same look in a tab that is dark already: another device of the owner's wants to type there. */
  async again(
    tab: OpenTab,
    site: Site,
  ): Promise<{ why: SignInFailure } | Pick<Opened, 'address' | 'document' | 'fields'>> {
    // The rest of an address can be a secret of its own, and no page is told apart by it (rule 16).
    const at = URL.parse(tab.page?.url ?? '');
    if (at?.origin !== site.origin) return { why: 'wrong_page' };
    return this.#p.browser.readBySignIn(tab, async (view) => {
      const page = this.#page(view);
      const { why, step, fields, document } = await page.look(at.origin, at.pathname, true);
      if (why !== null) return { why };
      if (step !== 'username' && step !== 'password') return { why: 'no_form' as const };
      // Where the name is asked for first, the password comes after it.
      const asks: LoginField[] = step === 'username' ? ['username', 'password'] : fields;
      return { address: `${at.origin}${at.pathname}`, document, fields: asks };
    });
  }

  async run(o: FillOrder): Promise<Filled> {
    const { origin, pathname } = new URL(o.address);
    if (origin !== o.site.origin) {
      if (o.dark !== undefined) this.#p.browser.lighten(o.tab, o.dark.back);
      return no('wrong_page');
    }
    const dark = o.dark ?? (await this.#darken(o.tab, o.opens));
    if (dark === null) return no('unsafe_page');
    return new Attempt(this.#p, o, dark.back).begin(origin, pathname);
  }

  /** Null: somebody else has the tab, or a log would take down what is typed. */
  async #darken(tab: OpenTab, opens = false): Promise<Dark | null> {
    if (isTraced()) return null;
    const back = tab.hold === 'owner_sign_in' ? 'owner_sign_in' : null;
    try {
      await this.#p.browser.darken(tab, { opens });
      return { back };
    } catch (e) {
      if (e instanceof XinuError && ['conflict', 'lease_limit'].includes(e.code)) return null;
      throw e;
    }
  }

  #page(page: PageView): LoginPage {
    return new LoginPage(page, this.#p.clock);
  }
}

/** One sign-in, from the dark to the light. */
class Attempt {
  readonly #p: FillParts;
  readonly #o: FillOrder;
  readonly #back: 'owner_sign_in' | null;
  readonly #flow: FlowStep[] = [];
  #origin = '';
  /** Of all steps, until the end: the site may tell each of them back. */
  #given: Released[] = [];
  #isTyped = false;
  #hasSentPassword = false;
  #hasSentCode = false;
  /** One for each page of the browser: what was looked at in one is not typed into another. */
  readonly #pages = new WeakMap<PageView, LoginPage>();

  constructor(p: FillParts, o: FillOrder, back: 'owner_sign_in' | null) {
    [this.#p, this.#o, this.#back] = [p, o, back];
  }

  async begin(origin: string, path: string): Promise<Filled> {
    this.#origin = origin;
    return this.#guarded(async () => {
      const { document } = this.#o;
      let first = await this.#look(path);
      if (document !== undefined && first.document !== document) return this.#end(no('page_changed'));
      if (first.why === 'wrong_page' && this.#o.opens === true) {
        await this.#p.browser.inDark(this.#o.tab, (page) => page.open(this.#o.address));
        first = await this.#look(path);
      }
      const halted = this.#halted();
      if (halted !== null) return this.#end(no(halted));
      if (first.why !== null) return this.#end(no(first.why));
      if (first.step === 'code' || first.step === null) return this.#end(no('no_form'));
      if (!this.#isKnown(first)) return this.#end(no('flow_changed'));
      const given = await this.#o.release(
        first.step === 'username' ? ['username', 'password'] : first.fields,
      );
      if ('refused' in given) return this.#end(no(given.refused));
      this.#take(given);
      return this.#goOn(first, true);
    });
  }

  /** Whatever breaks in between: the tab is never given back with something that was typed in it (audit note 3). */
  async #guarded(work: () => Promise<Filled>): Promise<Filled> {
    try {
      return await work();
    } catch (e) {
      // Not even the kind of the error is told, for it could have been made of what the page said.
      if (this.#hasSent) return this.#fail('unconfirmed');
      const halted = this.#halted();
      if (halted !== null) return this.#end(no(halted));
      const ended = await this.#end(no('unsafe_page'));
      if (this.#isTyped) return ended;
      throw e instanceof XinuError ? e : new XinuError('tool_failed', 'the sign-in could not begin');
    }
  }
  get #hasSent(): boolean {
    return this.#hasSentPassword || this.#hasSentCode;
  }
  #halted(): SignInFailure | null {
    return this.#o.halted?.() ?? null;
  }
  #take(given: Released): void {
    this.#given.push(given);
    this.#o.tab.keepsOut = (url) => {
      const all = [url.href, url.href.replaceAll('+', ' ')].flatMap((s) => [s, decoded(s)]);
      return this.#secrets(LEAST_KEPT_OUT).some((s) => all.some((a) => a.includes(s)));
    };
  }
  #value(name: LoginField): string | undefined {
    const field = this.#given.at(-1)?.fields.find((f) => f.name === name);
    return field === undefined ? undefined : new TextDecoder().decode(field.value);
  }
  #secrets(least: number): string[] {
    return this.#given
      .flatMap((g) => g.fields)
      .filter((f) => f.name !== 'username')
      .map((f) => new TextDecoder().decode(f.value))
      .filter((s) => s.length >= least);
  }
  #in<T>(act: (page: LoginPage) => Promise<T>): Promise<T> {
    const { browser, clock } = this.#p;
    return browser.inDark(this.#o.tab, (view) => {
      const page = this.#pages.get(view) ?? new LoginPage(view, clock);
      this.#pages.set(view, page);
      return act(page);
    });
  }
  /** An end that is not well. Once something was sent, only the site's own clear word says more than "not known". */
  #fail(reason: SignInFailure): Promise<Filled> {
    return this.#end(no(this.#hasSent && reason !== 'rejected' ? 'unconfirmed' : reason));
  }
  #look(path: string | null, isFirst = true): Promise<LoginSeen> {
    return this.#in((page) => page.look(this.#origin, path, isFirst));
  }
  #isKnown(at: LoginSeen): boolean {
    const { flow } = this.#o;
    return flow === null || flow[this.#flow.length] === stepOf(at.path, at.names);
  }

  async #goOn(first: LoginSeen, isFirst = false): Promise<Filled> {
    const end = this.#p.clock.elapsed() + HOLDS_MS;
    for (let at = first; ;) {
      const { step } = at;
      const page = stepOf(at.path, at.names);
      // The next try of a code is no page of its own, also where the site asks for it at another address.
      const isNextTry = step === 'code' && this.#hasSentCode && this.#o.flow === null;
      const isNew = !isNextTry && this.#flow.at(-1) !== page;
      const isTooLong = this.#p.clock.elapsed() > end || (isNew && this.#flow.length === MOST_PAGES);
      if (step === null || isTooLong) return this.#fail('no_form');
      if (isNew && !this.#isKnown(at)) return this.#fail('flow_changed');
      const wants: LoginField[] = step === 'password' ? ['username', 'password'] : [step];
      const values: Partial<Record<LoginField, string>> = {};
      for (const name of wants) {
        const value = this.#value(name);
        if (value !== undefined) values[name] = value;
      }
      // The last word before the call that types, with no wait between them.
      const may = (): boolean => {
        if (this.#halted() !== null) return false;
        if (step !== 'username') this.#o.sending?.();
        this.#isTyped = true;
        this.#hasSentPassword ||= step === 'password';
        this.#hasSentCode ||= step === 'code';
        return true;
      };
      const how = { isFirst: isFirst && at === first, may };
      const done = await this.#in((p) => p.type(this.#origin, at, values, how));
      // Did it stand in the page for a moment, a script there can have sent it.
      if (!done.sent) return this.#fail(this.#halted() ?? done.why ?? 'unsafe_page');
      if (isNew) this.#flow.push(page);
      const answer = await this.#in((p) => p.answered({ ...at, origin: this.#origin }));
      if (this.#p.browser.wasKeptOut(this.#o.tab)) return this.#fail('unsafe_page');
      if (answer === 'refused' && step !== 'code') return this.#fail('rejected');
      if (answer === 'silent') return this.#fail('no_form');
      const halted = this.#halted();
      if (halted !== null) return this.#fail(halted);

      // Before the password went, only its field is a way on: a page that has none yet is waited for. After it many a site
      // brings a field for a code a moment later.
      const next = await this.#in((p) =>
        this.#hasSentPassword ? p.later(this.#origin) : p.next(this.#origin),
      );
      if (next.why === 'new_account') return this.#fail('new_account');
      // Behind the sign-in a hidden field for a password is that of the settings, and nothing more is typed there.
      if (next.why === 'unsafe_page' && !this.#hasSentPassword) return this.#fail('unsafe_page');
      if (next.step === 'code') return this.#waitForCode(next);
      if (next.step === null) return this.#hasSentPassword ? this.#signedIn() : this.#fail('no_form');
      if (next.step === 'password' && !this.#hasSentPassword) {
        at = next;
        continue;
      }
      // The form is there again. Only the site's own clear word says that the login is wrong (rule 27), and after a code that
      // word is about the code.
      const isRefused = step !== 'code' && (await this.#in((p) => p.isRefused()));
      return this.#fail(isRefused ? 'rejected' : 'unconfirmed');
    }
  }

  /** The password is typed no more. It stays with the code for one thing: to see whether the site tells it back. */
  #waitForCode(at: LoginSeen): Filled {
    let isOver = false;
    const once = async (work: () => Promise<Filled>): Promise<Filled> => {
      if (isOver) throw new XinuError('conflict', 'this sign-in has ended');
      isOver = true;
      return this.#guarded(work);
    };
    return {
      result: { ok: false, reason: 'needs_code' },
      code: (release) =>
        once(async () => {
          // The page may have gone on while the owner looked for the code.
          const now = await this.#look(at.path, false);
          const halted = this.#halted();
          if (halted !== null) return this.#fail(halted);
          // The code is for the page that asked for it, and not for one that was loaded in its place.
          if (now.step !== 'code' || now.document !== at.document) return this.#fail('unconfirmed');
          const given = await release();
          if ('refused' in given) return this.#fail(given.refused);
          this.#take(given);
          return this.#goOn(now);
        }),
      giveUp: async () => {
        await once(() => this.#fail('needs_code'));
      },
    };
  }

  /**
   * The person whom the connection belongs to is there now. Where the site shows no name, nobody but the owner can say that:
   * all that is seen here is that it asks for no login any more.
   */
  async #signedIn(): Promise<Filled> {
    const { browser } = this.#p;
    const { tab, site } = this.#o;
    const flow = this.#flow;
    if (site.identity !== null) {
      const seen = await browser.inDark(tab, (page) => browser.sites.see(site, page));
      if (seen === null) return this.#fail('unconfirmed');
      return this.#end({ result: { ok: true, how: 'owner' }, flow, seen });
    }
    const asksNoMore = await browser.inDark(tab, async (page) => {
      // The page that came after the form can be one that still waits for something, so one is loaded anew.
      await page.open(site.signInUrl);
      return (await page.asksToSignIn()) === null;
    });
    if (!asksNoMore) return this.#fail('unconfirmed');
    return this.#end({ result: { ok: false, reason: 'to_confirm' }, flow });
  }

  /** The cover first, and only then the values go and the tab comes back to the light. */
  async #end(wanted: Filled): Promise<Filled> {
    const { browser, clock } = this.#p;
    const { tab, site } = this.#o;
    const told = this.#secrets(1);
    let end = wanted;
    let isCovered = !this.#isTyped;
    try {
      if (this.#isTyped) {
        await this.#in((page) => page.clear());
        const to = 'flow' in end ? `${site.origin}/` : site.signInUrl;
        await browser.cover(tab, site, to, async (view) =>
          // A page that cannot be read counts as one that shows it.
          tells(await new LoginPage(view, clock).everything().catch(() => told), told),
        );
        isCovered = true;
        // The owner goes on in that page by hand, and what they do there is not for the bot (R-618).
        if (!end.result.ok) tab.covered = NO_PAGE;
      }
    } catch {
      // Nobody can say what stands there now. The tab goes, and whoever asks hears no more than that is sure.
      end = no(this.#hasSent ? 'unconfirmed' : 'challenge_lost');
    }
    try {
      this.#o.over?.(end);
    } finally {
      for (const g of this.#given) g.wipe();
      this.#given = [];
      if (isCovered) browser.lighten(tab, this.#back);
      else await browser.drop(tab).catch(() => undefined);
    }
    return end;
  }
}

/** Whether one of these stands in what a page holds. */
export function tells(held: readonly string[], secrets: readonly string[]): boolean {
  return secrets.some((s) => {
    if (s.length >= LEAST_TELLING)
      return [s, encodeURIComponent(s)].some((x) => held.some((h) => h.includes(x)));
    const word = new RegExp(
      `(?<![\\p{L}\\p{N}])${s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')}(?![\\p{L}\\p{N}])`,
      'u',
    );
    return held.some((h) => word.test(h));
  });
}

function decoded(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
