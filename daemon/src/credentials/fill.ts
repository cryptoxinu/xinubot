import type { Browser } from '../browser/service.ts';
import type { Site } from '../browser/sites.ts';
import type { OpenTab, PageView } from '../browser/tabs.ts';
import type { SignInFailure, SignInResult } from '../browser/types.ts';
import { type LoginField, LoginPage, type LoginRead } from '../browser/page/login.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';

/** Rule 22: a name, a password and a code, each on a page of its own. */
const MOST_PAGES = 3;
/** So long a value may be in this process between the first page and the last. */
const HOLDS_MS = 60_000;
/** A shorter one stands on many pages by chance, so that it is found there says nothing. */
const LEAST_TELLING = 8;
/** The same for an address, where nothing is by chance but what is very short. */
const LEAST_KEPT_OUT = 4;

/** Values on their way into a page: bytes, which `wipe` overwrites. */
export interface Released {
  fields: { name: LoginField; value: Uint8Array }[];
  wipe(): void;
}
/** One page of a sign-in that worked: where it stands and how the site calls its fields. No value. */
export interface FlowStep {
  path: string;
  fields: string[];
}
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
  /** Asked for once, when the page was looked at and nobody else sees it any more. */
  release(fields: readonly LoginField[]): Promise<Released | { refused: SignInFailure }>;
}
/** A tab that nobody sees and nobody acts in, and whose it was before. */
export interface Dark {
  back: 'owner_sign_in' | null;
}
export type Filled =
  | { result: SignInResult & { ok: true }; flow: FlowStep[] }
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
const same = (a: FlowStep | undefined, b: FlowStep): boolean =>
  a !== undefined && a.path === b.path && JSON.stringify(a.fields) === JSON.stringify(b.fields);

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
    const read = (page: PageView): Promise<LoginRead> => this.#page(page).look(origin, pathname);
    return (await this.#p.browser.readBySignIn(tab, read)).why;
  }

  /**
   * Before the owner types a login: the tab goes dark, and the page that is there is looked at once (rules 6, 13 and 15).
   * `address` is what they sign for. `close` gives the tab back when nothing comes of it.
   */
  async open(
    tab: OpenTab,
    site: Site,
  ): Promise<{ why: SignInFailure } | { dark: Dark; address: string; close: () => void }> {
    const { browser } = this.#p;
    const dark = await this.#darken(tab);
    if (dark === null) return { why: 'unsafe_page' };
    const close = (): void => {
      browser.lighten(tab, dark.back);
    };
    try {
      // The rest of an address can be a secret of its own, and no page is told apart by it (rule 16).
      const seen = URL.parse(tab.page?.url ?? '');
      const at = seen === null ? null : `${seen.origin}${seen.pathname}`;
      const why = at === null || seen?.origin !== site.origin ? 'wrong_page' : await this.check(tab, at);
      if (why === null && at !== null) return { dark, address: at, close };
      close();
      return { why: why ?? 'wrong_page' };
    } catch (e) {
      close();
      throw e;
    }
  }

  async run(o: FillOrder): Promise<Filled> {
    const { origin, pathname } = new URL(o.address);
    if (origin !== o.site.origin) {
      if (o.dark !== undefined) this.#p.browser.lighten(o.tab, o.dark.back);
      return no('wrong_page');
    }
    const dark = o.dark ?? (await this.#darken(o.tab));
    if (dark === null) return no('unsafe_page');
    return new Attempt(this.#p, o, dark.back).begin(origin, pathname);
  }

  /** Null: somebody else has the tab, or a log would take down what is typed. */
  async #darken(tab: OpenTab): Promise<Dark | null> {
    // The library of the browser writes every message to the browser down when this is set (rule 34).
    if (/pw:|\*/.test(process.env['DEBUG'] ?? '')) return null;
    const back = tab.hold === 'owner_sign_in' ? 'owner_sign_in' : null;
    try {
      await this.#p.browser.darken(tab);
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
  #given: Released | null = null;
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
      let first = await this.#look(path);
      if (first.why === 'wrong_page' && this.#o.opens === true) {
        await this.#p.browser.inDark(this.#o.tab, (page) => page.open(this.#o.address));
        first = await this.#look(path);
      }
      if (first.why !== null) return this.#end(no(first.why));
      if (first.step === 'code' || first.step === null) return this.#end(no('no_form'));
      if (!this.#isKnown(first)) return this.#end(no('flow_changed'));
      const given = await this.#o.release(['username', 'password']);
      if ('refused' in given) return this.#end(no(given.refused));
      this.#take(given);
      return this.#goOn(first);
    });
  }

  /** Whatever breaks in between: the tab is never given back with something that was typed in it (audit note 3). */
  async #guarded(work: () => Promise<Filled>): Promise<Filled> {
    try {
      return await work();
    } catch (e) {
      // Not even the kind of the error is told, for it could have been made of what the page said.
      if (this.#isTyped) return this.#end(no('unconfirmed'));
      await this.#end(no('unsafe_page'));
      throw e instanceof XinuError ? e : new XinuError('tool_failed', 'the sign-in could not begin');
    }
  }
  #take(given: Released): void {
    this.#given = given;
    this.#o.tab.keepsOut = (url) => {
      const all = [url.href, url.href.replaceAll('+', ' ')].flatMap((s) => [s, decoded(s)]);
      return this.#secrets(LEAST_KEPT_OUT).some((s) => all.some((a) => a.includes(s)));
    };
  }
  #value(name: LoginField): string | undefined {
    const field = this.#given?.fields.find((f) => f.name === name);
    return field === undefined ? undefined : new TextDecoder().decode(field.value);
  }
  #secrets(least: number): string[] {
    return (['password', 'code'] as const)
      .flatMap((n) => this.#value(n) ?? [])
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
  #look(path: string | null): Promise<LoginRead> {
    return this.#in((page) => page.look(this.#origin, path));
  }
  #isKnown(at: LoginRead): boolean {
    const { flow } = this.#o;
    return flow === null || same(flow[this.#flow.length], { path: at.path, fields: at.names });
  }

  async #goOn(first: LoginRead): Promise<Filled> {
    const end = this.#p.clock.elapsed() + HOLDS_MS;
    for (let at = first; ;) {
      const { step } = at;
      const page: FlowStep = { path: at.path, fields: at.names };
      // The next try of a code is no page of its own, also where the site asks for it at another address.
      const isNextTry = step === 'code' && this.#hasSentCode && this.#o.flow === null;
      const isNew = !isNextTry && !same(this.#flow.at(-1), page);
      if (step === null || this.#p.clock.elapsed() > end) return this.#end(no('unconfirmed'));
      if (isNew && this.#flow.length === MOST_PAGES) return this.#end(no('unconfirmed'));
      if (isNew && !this.#isKnown(at)) return this.#end(no('flow_changed'));
      const wants: LoginField[] = step === 'password' ? ['username', 'password'] : [step];
      const values: Partial<Record<LoginField, string>> = {};
      for (const name of wants) {
        const value = this.#value(name);
        if (value !== undefined) values[name] = value;
      }
      this.#isTyped = true;
      const done = await this.#in((p) => p.type(this.#origin, at, values));
      if (!done.sent) return this.#end(no(done.why ?? 'unsafe_page'));
      this.#hasSentPassword ||= step === 'password';
      this.#hasSentCode ||= step === 'code';
      if (isNew) this.#flow.push(page);
      const answer = await this.#in((p) => p.answered(at));
      if (this.#p.browser.wasKeptOut(this.#o.tab)) return this.#end(no('unsafe_page'));
      if (answer === 'refused' && step !== 'code') return this.#end(no('rejected'));
      if (answer === 'silent') return this.#end(no('unconfirmed'));

      const next = await this.#look(null);
      // Behind the sign-in a hidden field for a password is that of the settings, and nothing more is typed there.
      if (next.why === 'unsafe_page' && !this.#hasSentPassword) return this.#end(no('unsafe_page'));
      if (next.step === 'code') return this.#waitForCode(next);
      if (next.step === null) return this.#signedIn();
      if (next.step === 'password' && !this.#hasSentPassword) {
        at = next;
        continue;
      }
      // The form is there again. Only the site's own clear word says that the login is wrong (rule 27).
      const isRefused = await this.#in((p) => p.isRefused());
      return this.#end(no(isRefused ? 'rejected' : 'unconfirmed'));
    }
  }

  /** What was typed so far is not needed for the code, so it does not wait with it. */
  #waitForCode(at: LoginRead): Filled {
    this.#forget();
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
          const now = await this.#look(at.path);
          if (now.step !== 'code') return this.#end(no(now.why ?? 'unconfirmed'));
          const given = await release();
          if ('refused' in given) return this.#end(no(given.refused));
          this.#take(given);
          return this.#goOn(now);
        }),
      giveUp: async () => {
        await once(() => this.#end(no('needs_code')));
      },
    };
  }

  /** The person whom the connection belongs to is there now, or the site asks nobody for a password any more. */
  async #signedIn(): Promise<Filled> {
    const { browser } = this.#p;
    const { tab, site } = this.#o;
    const isRight = await browser.inDark(tab, async (page) => {
      // Where the site shows no name, only a page that is loaded anew says so: the one that came after the form can be
      // one that still waits for something.
      if (site.identity === null) {
        await page.open(site.signInUrl);
        if ((await page.asksToSignIn()) !== null) return false;
      }
      return browser.sites.claim(site, page);
    });
    if (!isRight) return this.#end(no('unconfirmed'));
    return this.#end({ result: { ok: true, how: 'owner' }, flow: this.#flow });
  }

  /** The cover first, and only then the values go and the tab comes back to the light. */
  async #end(end: Filled): Promise<Filled> {
    const { browser, clock } = this.#p;
    const { tab, site } = this.#o;
    const told = this.#secrets(LEAST_TELLING);
    let isCovered = !this.#isTyped;
    try {
      if (this.#isTyped) {
        await this.#in((page) => page.clear());
        const to = end.result.ok ? `${site.origin}/` : site.signInUrl;
        await browser.cover(tab, site, to, async (view) =>
          told.length === 0 ? false : new LoginPage(view, clock).shows(told),
        );
        isCovered = true;
      }
    } catch {
      // Nobody can say what stands there now.
    } finally {
      this.#forget();
      if (isCovered) browser.lighten(tab, this.#back);
      else await browser.drop(tab).catch(() => undefined);
    }
    if (end.result.ok) browser.challenges.signedIn(tab.id);
    return end;
  }
  #forget(): void {
    this.#given?.wipe();
    this.#given = null;
  }
}

function decoded(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
