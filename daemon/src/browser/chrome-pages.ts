import type { BrowserContext, CDPSession, Page } from 'playwright-core';
import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import { PRIME_HOST } from '../web/egress/proxy.ts';
import type { Chrome } from './chrome/chrome.ts';
import type { SiteRule } from './classify.ts';
import { frameIdsOf } from './page/frame-ids.ts';
import type { Guard } from './page/guard.ts';
import { Tab } from './page/tab.ts';
import type { Running } from './running.ts';
import type { OpenTab, PageView, Pages } from './tabs.ts';

export interface PageRules {
  /** Why this tab may not go to this address; null when it may. */
  why(o: OpenTab, url: URL): string | null;
  /** Why no page of this tab may show this address in a frame; null when it may. */
  whyFrame(o: OpenTab, url: URL): string | null;
  isPlanned(o: OpenTab, origin: string, text: string): boolean;
  siteRule(o: OpenTab, origin: string): SiteRule | null;
  isOfAds(host: string): boolean;
}
export interface ChromePagesParts extends PageRules {
  clock: Clock;
  running: Running;
  /** The profile of the Chrome in which this tab has its place. */
  chromeOf(o: OpenTab): string;
  /** Something that a page opened by itself. */
  adopt(from: OpenTab, make: (o: OpenTab) => Promise<PageView>): Promise<boolean>;
  /** The same for a window of a tab that is held: it belongs to that tab. False: it may not stay. */
  putAbove(from: OpenTab, view: PageView): boolean;
  /** Every page is gone with the Chrome that was replaced on the disk while it ran. `o` gets the first of the new one. */
  lost(o: OpenTab): void;
  /** Every page there is, before anything is loaded in it. `opener`: the page of ours that it belongs to, if it is a window. */
  born(page: Page, opener: Promise<Page | null>): void;
}

/** So long may a page take to say which frames it has. */
const FRAMES_MS = 3000;

/** The pages of the real Chrome, each with its rules on it before it goes anywhere. */
export class ChromePages implements Pages {
  readonly #p: ChromePagesParts;
  readonly #tabs = new Map<Page, OpenTab>();
  readonly #chromes = new WeakMap<Page, Chrome>();
  /** The same, by the name that Chrome has for the page: only those whose own rules stand before their addresses. */
  readonly #ruled = new Map<string, { o: OpenTab; guard: Guard }>();
  /**
   * Windows that a page opened while its tab was held, by their name in Chrome. The library tells of a window only when
   * its first document is there, and who opened it is asked after that: the hold can be long over by then.
   */
  readonly #ofHeld = new Set<string>();
  readonly #stood = new WeakMap<Chrome, Promise<void>>();
  readonly #watched = new WeakSet<BrowserContext>();
  /** What we ourselves are opening in a context: until it is there, nobody knows whose a new page is. */
  readonly #making = new WeakMap<BrowserContext, Promise<void>>();

  constructor(p: ChromePagesParts) {
    this.#p = p;
  }

  async make(o: OpenTab, isOpen: () => boolean): Promise<PageView> {
    for (let n = 1; ; n++) {
      const chrome = await this.#p.running.need(this.#p.chromeOf(o), isOpen);
      try {
        return await chrome.whileOpen(this.#opened(o, chrome));
      } catch (e) {
        // A page that fails because its tab was closed says nothing of Chrome.
        if (n === 2 || this.#p.running.chrome !== chrome || !isOpen()) throw gone(e);
        // An app that was replaced while it runs opens no more tabs. Started anew, it is the new one (H9).
        await this.#p.running.close();
        this.#p.lost(o);
      }
    }
  }

  async #opened(o: OpenTab, chrome: Chrome): Promise<PageView> {
    await this.#stand(chrome);
    const context = o.as === 'public' ? await chrome.publicFor(ownerOf(o.runId), o.home) : chrome.profile;
    this.#watch(context);
    const page = await this.#own(context, async () => {
      const made = await context.newPage();
      this.#tabs.set(made, o);
      return made;
    });
    return this.#dress(o, page, chrome);
  }

  async #dress(o: OpenTab, page: Page, chrome: Chrome): Promise<PageView> {
    this.#chromes.set(page, chrome);
    page.once('close', () => this.#tabs.delete(page));
    const on = Tab.on(page, {
      ...{ clock: this.#p.clock, isPublic: o.as === 'public' },
      rules: { why: (url) => this.#p.why(o, url) },
      isPlanned: (origin, text) => this.#p.isPlanned(o, origin, text),
      siteRule: (origin) => this.#p.siteRule(o, origin),
      isOfAds: (host) => this.#p.isOfAds(host),
      reopenWay: () => this.#own(page.context(), () => chrome.reopenWay(page.context())),
    });
    const tab = await chrome.whileOpen(on);
    const { guard } = tab;
    const { frame } = guard;
    this.#ruled.set(frame, { o, guard });
    page.once('close', () => this.#ruled.delete(frame));
    return tab;
  }

  /**
   * Before the documents of a window that a page has opened, for the library tells of it only when its first one is
   * there. Until the window has rules of its own, those of the tab that opened it hold, at every address it is led to
   * (rule 25). What has rules already is judged by them here too: a request that was held here before the guard of the
   * window began never comes to that guard. Nothing but documents is stopped at all.
   */
  #stand(chrome: Chrome): Promise<void> {
    const there = this.#stood.get(chrome);
    if (there !== undefined) return there;
    const begin = async (): Promise<void> => {
      const browser = chrome.profile.browser();
      if (browser === null) throw new XinuError('tool_failed', 'the browser is gone');
      const cdp = await browser.newBrowserCDPSession();
      /** Every window there ever was. One that is just closing is on no list of Chrome, and is still no frame. */
      const windows = new Set<string>();
      cdp.on('Target.targetCreated', ({ targetInfo: { targetId, type, openerId } }) => {
        if (type !== 'page') return;
        windows.add(targetId);
        if (this.#isOfHeld(openerId ?? '')) this.#ofHeld.add(targetId);
      });
      cdp.on('Target.targetDestroyed', ({ targetId }) => this.#ofHeld.delete(targetId));
      await cdp.send('Target.setDiscoverTargets', { discover: true });
      cdp.on('Fetch.requestPaused', ({ requestId, frameId, request }) => {
        const answer = async (): Promise<void> => {
          const may = await this.#mayLoad(cdp, windows, frameId, request.url).catch(() => false);
          if (may) await cdp.send('Fetch.continueRequest', { requestId });
          else await cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
        };
        void answer().catch(() => undefined);
      });
      await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document' }] });
    };
    const work = begin();
    this.#stood.set(chrome, work);
    return work;
  }
  /** When nobody can say whose page opened it, it counts as one of the tab where the owner is at work. */
  #isOfHeld(opener: string): boolean {
    const from = this.#ruled.get(opener)?.o;
    if (from !== undefined) return from.hold !== null;
    return this.#ofHeld.has(opener) || [...this.#tabs.values()].some((o) => o.hold !== null);
  }
  async #mayLoad(
    cdp: CDPSession,
    windows: ReadonlySet<string>,
    frame: string,
    address: string,
  ): Promise<boolean> {
    const own = this.#ruled.get(frame);
    if (own !== undefined) return !own.guard.refuses(address);
    const url = URL.parse(address);
    if (url?.hostname === PRIME_HOST) return true;
    const { targetInfos } = await cdp.send('Target.getTargets');
    const window = targetInfos.find((t) => t.targetId === frame);
    // It is a frame inside a page. Rule 25 is about the page, and only what the owner bans for the work holds here too.
    if (window === undefined ? !windows.has(frame) : window.type !== 'page')
      return url !== null && this.#mayShow(frame, url);
    const from = this.#ruled.get(window?.openerId ?? '')?.o;
    if (from !== undefined && staysAlone(from)) return false;
    return from !== undefined && url !== null && this.#p.why(from, url) === null;
  }

  /**
   * Whether the page around this frame may show the address. Chrome does not say whose a frame is, so this is asked only
   * where some tab may not, and a frame that is found in no other tab counts as one of its own.
   */
  async #mayShow(frame: string, url: URL): Promise<boolean> {
    if (!/^https?:$/.test(url.protocol)) return true;
    const isFree = ([, o]: [Page, OpenTab]): boolean => this.#p.whyFrame(o, url) === null;
    const free = [...this.#tabs].filter(isFree);
    if (free.length === this.#tabs.size) return true;
    const late = (): Error => new XinuError('timeout', 'the page does not say which frames it has');
    const found = await Promise.all(
      free.map(([page]) =>
        withDeadline(this.#p.clock, FRAMES_MS, frameIdsOf(page), late).then(
          (ids) => ids.has(frame),
          () => false,
        ),
      ),
    );
    return found.includes(true);
  }

  #own<T>(context: BrowserContext, make: () => Promise<T>): Promise<T> {
    const before = this.#making.get(context) ?? Promise.resolve();
    const work = before.then(make);
    // What was made is not kept with it, or the last page of a context would stay for good.
    const quiet = work.then(
      () => undefined,
      () => undefined,
    );
    this.#making.set(context, quiet);
    return work;
  }

  /** Whatever else opens in this context was opened by a page (rule 9). */
  #watch(context: BrowserContext): void {
    if (this.#watched.has(context)) return;
    this.#watched.add(context);
    context.on('page', (page) => {
      const opener = this.#openerOf(context, page).catch(() => null);
      this.#p.born(page, opener);
      void this.#met(page, opener).catch(() => undefined);
    });
  }
  /**
   * Null for one that we opened. Chrome says who opened a window, also where the page may not know it. When it does not
   * say so either, the window belongs to the tab that was used last, but never beside one where the owner is at work: then
   * nobody can tell whose it is, and it is closed.
   */
  async #openerOf(context: BrowserContext, page: Page): Promise<Page | null> {
    await this.#making.get(context);
    if (this.#tabs.has(page)) return null;
    const opener = await page.opener().catch(() => null);
    if (opener !== null && this.#tabs.has(opener)) return opener;
    const from = await this.#openerIn(context, page);
    if (from !== null) return from;
    const all = [...this.#tabs].filter(([p]) => p.context() === context);
    if (all.some(([, o]) => o.hold !== null)) return null;
    return all.toSorted(([, a], [, b]) => b.usedAt - a.usedAt)[0]?.[0] ?? null;
  }
  async #openerIn(context: BrowserContext, page: Page): Promise<Page | null> {
    const o = this.#ruled.get((await namesOf(context, page))?.openerId ?? '')?.o;
    return [...this.#tabs].find(([p, of]) => of === o && o !== undefined && p === o.page?.page)?.[0] ?? null;
  }
  async #met(page: Page, opened: Promise<Page | null>): Promise<void> {
    const opener = await opened;
    if (page.isClosed() || this.#tabs.has(page)) return;
    const from = opener === null ? undefined : this.#tabs.get(opener);
    const name = (await namesOf(page.context(), page))?.targetId;
    const { chrome } = this.#p.running;
    // Beside a form that is filled in there is no second window, for nobody could say what it is given.
    if (from !== undefined && staysAlone(from)) return void (await page.close().catch(() => undefined));
    if (from !== undefined && from.hold !== null) return this.#metAbove(page, from, chrome);
    // One that was opened under the hand of the owner is no tab of a bot, however late it comes.
    const isTheirs = name === undefined || this.#ofHeld.has(name);
    const stays =
      !isTheirs &&
      from !== undefined &&
      chrome !== null &&
      (await this.#p.adopt(from, async (o) => {
        this.#tabs.set(page, o);
        const view = await this.#dress(o, page, chrome);
        // Its first document was judged by the rules of `from`; where it is now is looked at once more.
        await page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => undefined);
        const url = URL.parse(page.url());
        const why = url === null ? 'it is no address' : this.#p.why(o, url);
        if (why !== null) throw new XinuError('policy_blocked', why);
        return view;
      }));
    if (!stays) await page.close().catch(() => undefined);
  }
  /** A site that signs in somewhere else often does it in a window. The bot never hears of it. */
  async #metAbove(page: Page, from: OpenTab, chrome: Chrome | null): Promise<void> {
    this.#tabs.set(page, from);
    const view = chrome === null ? null : await this.#dress(from, page, chrome).catch(() => null);
    // Its first document was judged by the same rules before it was loaded.
    if (view === null || !this.#p.putAbove(from, view)) await page.close().catch(() => undefined);
  }

  async close(v: PageView): Promise<void> {
    await this.during(v, v.page.close({ runBeforeUnload: false })).catch(() => undefined);
  }
  during<T>(v: PageView, work: Promise<T>): Promise<T> {
    return this.#chromes.get(v.page)?.whileOpen(work) ?? work;
  }
  async endPublic(runId: string | null): Promise<void> {
    await this.#p.running.chrome?.endPublic(ownerOf(runId));
  }
  emptied(): Promise<void> {
    return this.#p.running.emptied();
  }
  used(): void {
    this.#p.running.used();
  }
}

/** What Chrome calls the page, and the one that opened it. Null: it is gone. */
async function namesOf(
  context: BrowserContext,
  page: Page,
): Promise<{ targetId: string; openerId?: string } | null> {
  try {
    const cdp = await context.newCDPSession(page);
    const { targetInfo } = await cdp.send('Target.getTargetInfo');
    void cdp.detach().catch(() => undefined);
    return targetInfo;
  } catch {
    return null;
  }
}
/** A form is filled in there, code goes a learned way, or a code stands there or is just to come, before the page is kept. */
const staysAlone = (o: OpenTab): boolean =>
  o.within !== null || o.page?.refuseWindow() === true || o.codeAt !== null;
const ownerOf = (runId: string | null): string => runId ?? 'owner';
const gone = (e: unknown): unknown =>
  e instanceof XinuError ? e : new XinuError('tool_failed', 'the browser opens no tab now');
