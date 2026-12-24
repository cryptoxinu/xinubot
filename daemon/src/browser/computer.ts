import type { CDPSession, Page } from 'playwright-core';
import type { ComputerId, ComputerInfo, LookCheck } from '../computers/types.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Browser } from './service.ts';
import { IDLE_MS, type OpenTab } from './tabs.ts';

/** The picture of one tab for the view: L54 takes its frames and gives its input through this session (rule 44). */
export interface ComputerPage {
  tab: string;
  page: Page;
  session: CDPSession;
  /** Read by code from the browser and never by the page. */
  origin: string;
}
/** What the view of L54 needs of the browser. Its frames, its input and who holds control are of that lane. */
export interface BrowserComputers {
  readonly source: 'browser';
  list(): ComputerInfo[];
  start(id: ComputerId, by: 'owner' | { runId: string }): Promise<ComputerInfo>;
  stop(id: ComputerId): Promise<void>;
  onChange(fn: (c: ComputerInfo) => void): void;
  /** The one tab that is shown (rule 43), or null while it sleeps. */
  shown(id: ComputerId): ComputerPage | null;
  /** Somebody looks: until the call that this gives back, nothing is closed for rest. */
  watch(id: ComputerId): () => void;
  /** The owner has control, or gives it back: every other observer and mutator stops. */
  freeze(id: ComputerId, on: boolean): void;
  /** `challenge`: a check that waits for the owner is still there. `public`: a tab without any sign-in. */
  allowed(id: ComputerId, scope: 'challenge' | 'public'): boolean;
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
const PREFIX = 'cmp_browser_';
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
    const work = tab?.runId == null ? undefined : { bot: browser.whoIs(tab.runId).bot, runId: tab.runId };
    return {
      ...{
        id: `${PREFIX}${space}`,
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
  const pageOf = (id: ComputerId): OpenTab | null => browser.shown(spaceOf(id));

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
      if (browser.tabs.all.some((o) => o.space === space && o.runId !== null))
        throw new XinuError('conflict', 'a bot is at work in it');
      if (own?.tab.space === space) await browser.drop(own.tab);
      if (browser.running.key?.split('/')[0] === space) await browser.running.close();
    },
    onChange: (fn) => {
      let last = '';
      browser.onChange(() => {
        for (const s of p.spaces()) {
          const c = info(s);
          const now = JSON.stringify(c);
          if (now !== last) fn(c);
          last = now;
        }
      });
    },
    shown(id) {
      const o = pageOf(id);
      const session = o?.page?.guard.session ?? null;
      if (o?.page == null || session === null) return null;
      return { tab: o.id, page: o.page.page, session, origin: o.page.origin };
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
    allowed(id, scope) {
      const o = pageOf(id);
      if (o === null) return false;
      return scope === 'public'
        ? o.as === 'public'
        : browser.challenges.isWaiting(o.id) && o.pin?.why === 'challenge';
    },
    async sensitive(id) {
      const o = pageOf(id);
      if (o?.page == null) return false;
      return o.hold !== null || (await o.page.holdsPassword());
    },
    async lookCheck(id) {
      const o = pageOf(id);
      const hasPassword = o?.page != null && (await o.page.holdsPassword());
      const filled = o?.page != null && (await o.page.hasTyped());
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
