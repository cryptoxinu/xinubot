import type { BrowserContext, Page } from 'playwright-core';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Chrome } from './chrome/chrome.ts';
import type { SiteRule } from './classify.ts';
import { Tab } from './page/tab.ts';
import type { Running } from './running.ts';
import type { OpenTab, PageView, Pages } from './tabs.ts';

export interface PageRules {
  /** Why this tab may not go to this address; null when it may. */
  why(o: OpenTab, url: URL): string | null;
  isPlanned(o: OpenTab, origin: string, text: string): boolean;
  siteRule(o: OpenTab, origin: string): SiteRule | null;
}
export interface ChromePagesParts extends PageRules {
  clock: Clock;
  running: Running;
  /** Something that a page opened by itself. */
  adopt(from: OpenTab, make: (o: OpenTab) => Promise<PageView>): Promise<boolean>;
  /** Every page is gone with the Chrome that was replaced on the disk while it ran. */
  lost(): void;
  /** Every page there is, before anything is loaded in it. */
  born(page: Page): void;
}

/** The pages of the real Chrome, each with its rules on it before it goes anywhere. */
export class ChromePages implements Pages {
  readonly #p: ChromePagesParts;
  readonly #tabs = new Map<Page, OpenTab>();
  readonly #watched = new WeakSet<BrowserContext>();
  /** What we ourselves are opening in a context: until it is there, nobody knows whose a new page is. */
  readonly #making = new Map<BrowserContext, Promise<unknown>>();

  constructor(p: ChromePagesParts) {
    this.#p = p;
  }

  async make(o: OpenTab): Promise<PageView> {
    for (let n = 1; ; n++) {
      const chrome = await this.#p.running.need(o.chrome);
      try {
        const context = o.as === 'public' ? await chrome.publicFor(ownerOf(o.runId)) : chrome.profile;
        this.#watch(context);
        const page = await this.#own(context, async () => {
          const made = await context.newPage();
          this.#tabs.set(made, o);
          return made;
        });
        return await this.#dress(o, page, chrome);
      } catch (e) {
        if (n === 2 || this.#p.running.chrome !== chrome) throw gone(e);
        // An app that was replaced while it runs opens no more tabs. Started anew, it is the new one (H9).
        await this.#p.running.close();
        this.#p.lost();
      }
    }
  }

  async #dress(o: OpenTab, page: Page, chrome: Chrome): Promise<PageView> {
    page.once('close', () => this.#tabs.delete(page));
    return Tab.on(page, {
      ...{ clock: this.#p.clock, isPublic: o.as === 'public' },
      rules: { why: (url) => this.#p.why(o, url) },
      isPlanned: (origin, text) => this.#p.isPlanned(o, origin, text),
      siteRule: (origin) => this.#p.siteRule(o, origin),
      reopenWay: () => this.#own(page.context(), () => chrome.reopenWay(page.context())),
    });
  }

  #own<T>(context: BrowserContext, make: () => Promise<T>): Promise<T> {
    const before = this.#making.get(context) ?? Promise.resolve();
    const work = before.then(make);
    const quiet = work.catch(() => undefined);
    this.#making.set(context, quiet);
    return work;
  }

  /** Whatever else opens in this context was opened by a page (rule 9). */
  #watch(context: BrowserContext): void {
    if (this.#watched.has(context)) return;
    this.#watched.add(context);
    context.on('page', (page) => {
      this.#p.born(page);
      void this.#met(context, page).catch(() => undefined);
    });
  }
  async #met(context: BrowserContext, page: Page): Promise<void> {
    await this.#making.get(context);
    if (page.isClosed() || this.#tabs.has(page)) return;
    const opener = await page.opener().catch(() => null);
    const from = (opener === null ? undefined : this.#tabs.get(opener)) ?? this.#lastIn(context);
    const { chrome } = this.#p.running;
    const stays =
      from !== undefined &&
      chrome !== null &&
      (await this.#p.adopt(from, async (o) => {
        this.#tabs.set(page, o);
        const view = await this.#dress(o, page, chrome);
        // It began to load before anybody could look at where it goes.
        await page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => undefined);
        const url = URL.parse(page.url());
        const why = url === null ? 'it is no address' : this.#p.why(o, url);
        if (why !== null) throw new XinuError('policy_blocked', why);
        return view;
      }));
    if (!stays) await page.close().catch(() => undefined);
  }
  #lastIn(context: BrowserContext): OpenTab | undefined {
    return [...this.#tabs]
      .filter(([page]) => page.context() === context)
      .map(([, o]) => o)
      .toSorted((a, b) => b.usedAt - a.usedAt)[0];
  }

  async close(v: PageView): Promise<void> {
    await v.page.close({ runBeforeUnload: false }).catch(() => undefined);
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

const ownerOf = (runId: string | null): string => runId ?? 'owner';
const gone = (e: unknown): unknown =>
  e instanceof XinuError ? e : new XinuError('tool_failed', 'the browser opens no tab now');
