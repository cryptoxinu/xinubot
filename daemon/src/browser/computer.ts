import type { CDPSession, Page } from 'playwright-core';
import type { ComputerId, ComputerInfo, LookCheck } from '../computers/types.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Browser } from './service.ts';
import { IDLE_MS, type OpenTab, computerOf, frontOf } from './tabs.ts';

/** The picture of one tab for the view: L54 takes its frames and gives its input through this session (rule 44). */
export interface ComputerPage {
  tab: string;
  page: Page;
  session: CDPSession;
  /** Read by code from the browser and never by the page. */
  origin: string;
}
/** In the window of the page. */
export interface Point {
  x: number;
  y: number;
}
export interface OwnerTarget {
  origin: string;
  path: string;
  role: string;
  label: string;
  /** For a password, a code or a card: nothing of it may be written down. */
  secret: boolean;
  /** It fell into another tab than the one that is recorded. */
  otherTab: boolean;
}
/** What the view of L54 needs of the browser. Its frames, its input and who holds control are of that lane. */
export interface BrowserComputers {
  readonly source: 'browser';
  list(): ComputerInfo[];
  start(id: ComputerId, by: 'owner' | { runId: string }): Promise<ComputerInfo>;
  stop(id: ComputerId): Promise<void>;
  onChange(fn: (c: ComputerInfo) => void): void;
  /** The tab that was asked for by its lease, or the one of rule 43 (R-500). Null while there is none. */
  shown(id: ComputerId, at?: string): ComputerPage | null;
  /** The other tabs in work of the run whose tab is shown, each by the name of its site. */
  also(id: ComputerId, at?: string): { at: string; name: string }[];
  /** Somebody looks: until the call that this gives back, nothing is closed for rest. */
  watch(id: ComputerId): () => void;
  /** The owner has control, or gives it back: every other observer and mutator stops. */
  freeze(id: ComputerId, on: boolean): void;
  /**
   * Whether an input of the owner may go to this tab without him holding the whole browser. `public`: only in a tab
   * without any sign-in. `challenge`: only into the check that waits for him, and in a tab of a kept profile only with
   * his signature (R-501). `point`: where it falls; none for the keyboard.
   */
  allowed(
    id: ComputerId,
    scope: 'challenge' | 'public',
    e: { at?: string; point?: Point; signed: boolean },
  ): Promise<boolean>;
  /** What an input of the owner fell on, for a recorded take. Null: nothing that has a name. */
  target(id: ComputerId, at: string, point?: Point): Promise<OwnerTarget | null>;
  /** Something that only the owner may see is on the page or being typed there. */
  sensitive(id: ComputerId): Promise<boolean>;
  lookCheck(id: ComputerId): Promise<LookCheck>;
  closeOwnerItems(id: ComputerId): Promise<void>;
}
declare module '../host.ts' {
  interface PortMap {
    browserComputers: BrowserComputers;
  }
}
/** Code types a login there now: nobody sees it, the owner neither (rule 15 of L18a). */
const isDark = (o: OpenTab): boolean => o.hold === 'fill';
const PREFIX = computerOf('');
const STARTS_MS = 60_000;

export function browserComputers(p: {
  browser: Browser;
  clock: Clock;
  spaces(): { id: string; name: string }[];
}): BrowserComputers {
  const { browser } = p;
  const starting = new Set<string>();
  /** The tab that the owner opened with nobody at work, and what ends it. */
  let own: { tab: OpenTab; rest: { cancel(): void } | null } | null = null;
  let watchers = 0;

  const spaceOf = (id: ComputerId): string => {
    const space = id.slice(PREFIX.length);
    if (!id.startsWith(PREFIX) || !p.spaces().some((s) => s.id === space))
      throw new XinuError('not_found', 'there is no such computer');
    return space;
  };
  const info = ({ id: space, name }: { id: string; name: string }): ComputerInfo => {
    const tab = browser.shown(space);
    const { why } = browser.running;
    const isAwake = browser.state(space) !== 'stopped' && tab?.page != null;
    const state = starting.has(space)
      ? 'starting'
      : isAwake
        ? 'awake'
        : why === null
          ? 'asleep'
          : 'unavailable';
    const work =
      tab?.runId == null || browser.isLeft(tab)
        ? undefined
        : { bot: browser.whoIs(tab.runId).bot, runId: tab.runId };
    return {
      ...{
        id: computerOf(space),
        source: 'browser',
        space,
        name: `Browser (${name})`,
        machine: 'host',
        state,
      },
      ...(state === 'starting' ? { startsWithinMs: STARTS_MS } : {}),
      ...(state === 'unavailable' ? { reason: 'tool_failed' as const } : {}),
      ...(work === undefined ? {} : { work }),
    };
  };
  const infoOf = (space: string): ComputerInfo =>
    info(p.spaces().find((s) => s.id === space) ?? { id: space, name: space });
  /** Two minutes after the last viewer has left (rule 45). */
  const rest = (): void => {
    if (own === null) return;
    const mine = own;
    mine.rest?.cancel();
    mine.rest =
      watchers > 0
        ? null
        : p.clock.setTimer(IDLE_MS, () => {
            if (own === mine) own = null;
            void browser.drop(mine.tab);
          });
  };
  const pageOf = (id: ComputerId, at?: string): OpenTab | null => {
    const space = spaceOf(id);
    if (at === undefined) return browser.shown(space);
    const o = browser.tabs.get(at);
    if (o.space !== space) throw new XinuError('not_found', 'that tab is of another computer');
    return o;
  };
  const nameOf = (o: OpenTab): string =>
    browser.siteOf(o)?.label ?? URL.parse(o.address)?.host.replace(/^www\./, '') ?? '';

  return {
    source: 'browser',
    list: () => p.spaces().map(info),
    async start(id, by) {
      const space = spaceOf(id);
      if (by !== 'owner' || browser.shown(space)?.page != null) return infoOf(space);
      starting.add(space);
      try {
        const tab = await browser.take({ runId: null, space, as: 'public' }, { wait: true });
        await browser.visit(tab, 'about:blank');
        browser.tabs.pin(tab.id, p.clock.now() + 24 * 3_600_000, 'owner');
        own = { tab, rest: null };
        rest();
      } finally {
        starting.delete(space);
      }
      return infoOf(space);
    },
    async stop(id) {
      const space = spaceOf(id);
      const ofRuns = browser.tabs.all.filter((o) => o.space === space && o.runId !== null);
      if (ofRuns.some((o) => !browser.isLeft(o))) throw new XinuError('conflict', 'a bot is at work in it');
      await Promise.all(ofRuns.map((o) => browser.drop(o)));
      if (own?.tab.space === space) await browser.drop(own.tab);
      if (browser.running.key?.split('/')[0] === space) await browser.running.close();
    },
    onChange: (fn) => {
      const last = new Map<string, readonly unknown[]>();
      browser.onChange(() => {
        for (const s of p.spaces()) {
          const c = info(s);
          const tab = browser.shown(s.id);
          // Whoever looks on also has to hear when another window comes to the front, or nobody may see the page any more.
          const now = [JSON.stringify(c), tab?.hold, tab === null ? null : frontOf(tab)];
          const was = last.get(s.id);
          last.set(s.id, now);
          if (was === undefined || now.some((x, i) => x !== was[i])) fn(c);
        }
      });
    },
    also(id, at) {
      const o = pageOf(id, at);
      if (o === null || o.runId === null) return [];
      const others = browser.tabs.ofRun(o.runId).filter((x) => x !== o && x.address !== '');
      return others.map((x) => ({ at: x.id, name: nameOf(x) }));
    },
    shown(id, at) {
      const o = pageOf(id, at);
      const page = o === null || isDark(o) ? null : frontOf(o);
      const session = page?.guard.session ?? null;
      if (o === null || page === null || session === null) return null;
      return { tab: o.id, page: page.page, session, origin: page.origin };
    },
    watch(id) {
      spaceOf(id);
      const over = browser.watch();
      watchers += 1;
      rest();
      let isOver = false;
      return () => {
        if (isOver) return;
        isOver = true;
        watchers -= 1;
        over();
        rest();
      };
    },
    freeze: (id, on) => {
      browser.freeze(spaceOf(id), on);
    },
    async allowed(id, scope, { at, point, signed }) {
      const o = pageOf(id, at);
      if (o?.page == null || isDark(o)) return false;
      if (scope === 'public') return o.as === 'public';
      const isWaiting = browser.challenges.isWaiting(o.id) && o.pin?.why === 'challenge';
      if (!isWaiting || (o.as !== 'public' && !signed)) return false;
      return o.page.isOfCheck(point ?? null);
    },
    async target(id, at, point) {
      const o = pageOf(id);
      if (o === null || isDark(o)) return null;
      const seen = (await frontOf(o)?.targetAt(point ?? null)) ?? null;
      if (seen === null) return null;
      return { ...seen, secret: seen.secret || o.hold !== null, otherTab: o.id !== at };
    },
    async sensitive(id) {
      const o = pageOf(id);
      if (o?.page == null) return false;
      return o.hold !== null || (await o.page.holdsPassword());
    },
    async lookCheck(id) {
      const o = pageOf(id);
      const page = o === null ? null : frontOf(o);
      const hasPassword = page !== null && (await page.holdsPassword());
      const filled = page !== null && (await page.hasTyped());
      const why: LookCheck['why'] = [
        ...(filled ? (['filled_field'] as const) : []),
        ...(hasPassword ? (['password_field'] as const) : []),
        ...(own !== null ? (['owner_tab'] as const) : []),
      ];
      return { ok: why.length === 0, why };
    },
    async closeOwnerItems(id) {
      const space = spaceOf(id);
      if (own?.tab.space !== space) return;
      const { tab } = own;
      own = null;
      await browser.drop(tab);
    },
  };
}
