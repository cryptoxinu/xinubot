import type { Labels } from '@xinu/proto';
import type { ComputerId } from '../computers/types.ts';
import { Quoted, XinuError } from '../errors.ts';
import type { ResourceLeases } from '../engine/types.ts';
import { sourceRef } from '../connections/registry.ts';
import type { HomeDevice } from '../policy/hard-blocks.ts';
import type { Clock } from '../ports.ts';
import { NONE } from '../tools/labels.ts';
import { type Keeps, Line, TABS_A_RUN, type Want } from './line.ts';
import type { Tab } from './page/tab.ts';
import type { HoldReason, PinReason, TabAs, TabLease } from './types.ts';

/** 07, section 11: a tab that nobody uses closes after this. */
export const IDLE_MS = 2 * 60_000;
/** A lease that waits in the line has no tab yet and no idle time. The line itself ends the wait after 15 minutes. */
const IN_LINE_MS = 20 * 60_000;
/** Of tabs that wait for the owner to pass a check, or in the middle of an errand (rule 11). */
const MOST_PINNED = 2;
const COUNTED: ReadonlySet<PinReason> = new Set<PinReason>(['challenge', 'errand']);
const KEPT_ENDS = 300;
/** Of windows that stand above one page while the owner signs in there. */
const MOST_ABOVE = 3;

export type PageView = Pick<Tab, keyof Tab>;
/** Where pages come from: the one Chrome, or what a test puts in its place. */
export interface Pages {
  /** A page of its own in the Chrome of this tab, which is started if need be. `isOpen`: nobody has closed the tab yet. */
  make(o: OpenTab, isOpen: () => boolean): Promise<PageView>;
  close(v: PageView): Promise<void>;
  /** Settles as `work` in this page does, or fails when its Chrome has ended: the library does not always say that. */
  during<T>(v: PageView, work: Promise<T>): Promise<T>;
  /** The last public tab of this run is closed: nothing of what it did there stays. */
  endPublic(runId: string | null): Promise<void>;
  /** The last tab of all is closed. */
  emptied(): Promise<void>;
  /** Somebody used it just now. */
  used(): void;
}

/** No document has this name: whatever stands in the tab, the bot gets an empty page. */
export const NO_PAGE = '';
/** The computer in the view that shows the tabs of this space (R-500). */
export const computerOf = (space: string): ComputerId => `cmp_browser_${space}`;
/** One tab under its lease. Its page can go while the lease stands, and is then opened again at its address. */
export interface OpenTab {
  readonly id: string;
  readonly runId: string | null;
  /** The same for a tab and for every window that its page has opened: each of them can lead another one away. */
  readonly group: string;
  readonly space: string;
  readonly as: TabAs;
  /** The one device at home that this tab is for, and nothing else opens in it (R-732). */
  readonly home?: HomeDevice | undefined;
  /** The profile folder that it needs. */
  readonly chrome: string;
  /** The `binding` of its account when it was opened: of whoever is another one since it shows nothing. */
  bound: number | null;
  page: PageView | null;
  /** Where it stands, or stood when its page went. Empty: it was never anywhere. */
  address: string;
  title: string;
  pin: { why: PinReason; until: number } | null;
  hold: HoldReason | null;
  /** Windows that its page opened while it was held: a part of it for the owner, with no name that a bot could give. */
  above: PageView[];
  /** What was typed to sign in, for as long as that lasts: an address that carries it is not opened. */
  keepsOut: ((url: URL) => boolean) | null;
  /** The document that code looked at after it had typed a login, or `NO_PAGE`. The bot gets this one or an empty page. */
  covered: string | null;
  /** The origin for which a code of the owner was typed here: until the tab closes nothing of it leaves for another one. */
  codeAt: string | null;
  /** While code goes a learned way: the one origin that anything of it may reach, and it opens no window. */
  within: string | null;
  /** The use of the vault whose login was typed here, until the owner is asked whether it is them. */
  typed: string | null;
  /** The hand of the owner ends: no window comes any more. */
  isEnding: boolean;
  /** Its page was opened anew, and whoever reads it next is told so. */
  reopened: boolean;
  /** What became of the windows that its page opened. `Tabs.windows` tells it, each time what is new. */
  opened: string[];
  closed: number;
  usedAt: number;
  /** One thing at a time in one page. */
  queue: Promise<unknown>;
}

/** Of whatever comes from this tab: strangers wrote it, and a signed-in site shows what is the owner's. */
export function labelsOfTab({ as, home, space }: Pick<OpenTab, 'as' | 'home' | 'space'>): Labels {
  const source =
    as === 'public' ? (home === undefined ? null : `home:${home.address}`) : sourceRef(as.account);
  const mine = source === null ? {} : { private: true, privateSources: [source] };
  return { ...NONE, spaces: [space], untrusted: true, ...mine };
}

export const NO_FILE = 'no file is taken from it';
export const NO_PICTURE = 'no picture is made of it: read the page with `snapshot`';
/** Nobody can take a code out of a picture or a file, so none is made of a page that can show one (rule 35). */
export function requireNoCode(o: Pick<OpenTab, 'codeAt'>, so: string): void {
  if (o.codeAt !== null)
    throw new XinuError('policy_blocked', `a code of the owner was typed in this tab, so ${so}`);
}

export interface TabsParts {
  clock: Clock;
  leases(): ResourceLeases;
  pages: Pages;
  /** How many there may be at this moment. */
  most(): number;
  /** The owner looks at the browser or has taken it over. */
  isWatched(): boolean;
  /** Goes to this address in the page of the tab, after everything that has to be known before it is known. */
  go(o: OpenTab, page: PageView, url: string): Promise<void>;
  /** A tab lost its page while it waited for the owner. */
  lost(o: OpenTab): void;
  ended(o: OpenTab): void;
}

/** Every tab of a person: under a lease, in the one line, and closed with the end of its lease (rules 8 to 12). */
export class Tabs {
  readonly #p: TabsParts;
  readonly line: Line;
  readonly #all = new Map<string, OpenTab>();
  /** Where the tabs were that are closed, for the answer to whoever still names one. */
  readonly #ends = new Map<string, { runId: string | null; address: string; labels: Labels }>();
  readonly #closing = new Map<string, Promise<void>>();
  /** Pages under way, by the tab: a place is given on only when its page is there and closed again. */
  readonly #making = new Map<OpenTab, Promise<PageView>>();

  constructor(p: TabsParts) {
    this.#p = p;
    this.line = new Line({
      ...{ clock: p.clock, tabs: () => p.most(), keeps: () => this.#keeps() },
      onTurn: (lost) => this.#without(lost.map((w) => w.id)),
      onPlace: (id, place) => p.leases().note(id, { place }),
    });
  }

  #keeps(): Keeps | null {
    if (this.#p.isWatched()) return 'owner';
    return this.all.some((o) => o.pin?.why === 'challenge' || o.pin?.why === 'sign_in') ? 'challenge' : null;
  }
  get all(): readonly OpenTab[] {
    return [...this.#all.values()];
  }
  /** Something needs the open Chrome: a tab has a place, or somebody waits in one. */
  get inUse(): boolean {
    return this.line.held.length > 0 || this.#p.isWatched();
  }
  ofRun(runId: string | null): OpenTab[] {
    return this.all.filter((o) => o.runId === runId);
  }
  /** A page being closed still takes a place in the line, but the run need do nothing to free it. */
  isFullOf(runId: string): boolean {
    const held = this.line.held;
    const mine = held.filter((h) => h.runId === runId && this.#all.has(h.id));
    return held.every((h) => h.runId === runId) && mine.length >= Math.min(this.#p.most(), TABS_A_RUN);
  }

  /** There are more wishes than places, with `more` beside those that wait. The place of a page being closed is free soon. */
  isShort(more = 0): boolean {
    const held = this.all.filter((o) => this.line.holds(o.id)).length;
    return held + this.line.waits + more > this.#p.most();
  }
  /** As many as may wait for the owner do so already, beside this one. */
  isPinFull(id: string): boolean {
    const others = this.all.filter((x) => x.id !== id && x.pin !== null && COUNTED.has(x.pin.why));
    return others.length >= MOST_PINNED;
  }

  /** Waits in the line and answers when the tab may open. */
  async lease(
    w: Pick<OpenTab, 'runId' | 'space' | 'as' | 'home' | 'chrome'> & {
      bound?: number | null;
      group?: string;
    },
    o: { wait: boolean; signal: AbortSignal },
  ): Promise<OpenTab> {
    const { runId } = w;
    const { id } = this.#p.leases().acquire({
      ...{ kind: 'tab', resource: 'about:blank', ttlMs: IN_LINE_MS },
      ...(runId === null ? {} : { runId }),
    });
    const mine: OpenTab = {
      ...{
        bound: null,
        group: id,
        ...w,
        id,
        page: null,
        address: '',
        title: '',
        pin: null,
        hold: null,
        reopened: false,
      },
      ...{
        above: [],
        ...{ keepsOut: null, covered: null, typed: null, codeAt: null, within: null, isEnding: false },
        opened: [],
        closed: 0,
        usedAt: this.#p.clock.now(),
        queue: Promise.resolve(),
      },
    };
    this.#all.set(id, mine);
    try {
      await this.line.enter(wantOf(mine), o);
    } catch (e) {
      this.#all.delete(id);
      this.#p.leases().release(id);
      if (e instanceof XinuError && e.code === 'lease_limit' && e.details === undefined) {
        // By their names alone: where a page has led is told by a look at it, as text of that page.
        const open = this.ofRun(runId).map((x) => x.id);
        const which = open.length === 0 ? '' : `: ${open.join(', ')}`;
        throw new XinuError(e.code, `${e.message}${which}`, { open });
      }
      throw e;
    }
    this.#p.leases().unpin(id, IDLE_MS);
    return mine;
  }

  /** The tab with this id. `runId`: only if it is of this run; nobody hears whether another one has it. */
  get(id: string, runId?: string | null): OpenTab {
    const o = this.#all.get(id);
    if (o !== undefined && (runId === undefined || o.runId === runId)) return o;
    const end = this.#ends.get(id);
    const mine = end !== undefined && (runId === undefined || end.runId === runId) ? end : undefined;
    if (mine === undefined) throw new XinuError('not_found', 'there is no such tab: open the address again');
    if (mine.address === '') throw new XinuError('not_found', 'this tab is closed; it was at no page');
    const { address, labels } = mine;
    // The site chose it: it may have sent on from the address that was asked for.
    throw new Quoted(
      new XinuError('not_found', `this tab is closed; it was at ${address}`, { address }),
      labels,
    );
  }
  view(o: OpenTab): TabLease {
    const { id, runId, space, as, pin } = o;
    // Where the owner is while they sign in is theirs: such an address can hold a code.
    const at =
      o.hold === null ? { url: o.page?.url ?? o.address, title: o.title } : { url: o.address, title: '' };
    const expiresAt = pin?.until ?? o.usedAt + IDLE_MS;
    return {
      ...{ id, runId, space, as, ...at },
      ...{ pinned: pin !== null, expiresAt },
    };
  }

  /**
   * Does something in the page of a tab, one after the other. A tab whose page went gets a new one at its address,
   * unless `opens` says that it goes somewhere else anyway, or `stays` that only the page that is there will do. `holder`:
   * whoever holds it may still use it.
   */
  use<T>(
    o: OpenTab,
    act: (page: PageView) => Promise<T>,
    { opens = false, stays = false, holder = false, signal = new AbortController().signal } = {},
  ): Promise<T> {
    const isHeld = (): boolean => o.hold !== null && !holder;
    const held = (): XinuError =>
      new XinuError('lease_limit', 'something else works in this tab now', { reason: o.hold });
    // Whoever holds it is not waited for: that could last for as long as the owner looks for a code.
    if (isHeld()) return Promise.reject(held());
    const work = o.queue.then(async () => {
      signal.throwIfAborted();
      if (this.#all.get(o.id) !== o) this.get(o.id);
      if (isHeld()) throw held();
      const done = this.#keepAlive(o);
      try {
        if (!this.line.holds(o.id)) await this.line.enter(wantOf(o), { wait: true, signal });
        return await this.line.during(o.id, async () => {
          try {
            if (stays && (o.page === null || o.page.page.isClosed()))
              throw new XinuError('not_found', 'the page of this tab is gone', { reason: 'page_gone' });
            const page = await this.#pageOf(o, opens);
            signal.throwIfAborted();
            return await this.#p.pages.during(page, act(page));
          } catch (e) {
            if (o.page?.page.isClosed() === true) o.page = null;
            throw e;
          } finally {
            this.#note(o);
            this.#p.pages.used();
          }
        });
      } finally {
        done();
      }
    });
    o.queue = work.catch(() => undefined);
    return work;
  }

  async #pageOf(o: OpenTab, opens: boolean): Promise<PageView> {
    // A window that a page has opened has its name before its document is there.
    await this.#making.get(o)?.catch(() => undefined);
    if (o.page !== null && !o.page.page.isClosed()) return o.page;
    if (this.#all.get(o.id) !== o) return this.#gone(o);
    const { address } = o;
    const page = await this.#made(o, () => this.#fresh(o));
    if (address === '' || opens) return page;
    o.reopened = true;
    await this.#p.go(o, page, address);
    return page;
  }
  /** Where a code was typed the address can hold it, so its new page is kept to that origin before it goes there. */
  async #fresh(o: OpenTab): Promise<PageView> {
    const page = await this.#p.pages.make(o, () => this.#all.get(o.id) === o);
    if (o.codeAt === null) return page;
    try {
      await page.keepTo(o.codeAt);
    } catch (e) {
      await this.#p.pages.close(page);
      throw e;
    }
    return page;
  }
  /** Its page, unless it was closed meanwhile: whoever closed it then closes that too. */
  async #made(o: OpenTab, make: () => Promise<PageView>): Promise<PageView> {
    const making = make();
    this.#making.set(o, making);
    let page: PageView;
    try {
      page = await making;
    } finally {
      this.#making.delete(o);
    }
    if (this.#all.get(o.id) !== o) return this.#gone(o);
    o.page = page;
    return page;
  }
  #gone(o: OpenTab): never {
    this.get(o.id);
    throw new XinuError('not_found', 'this tab is closed');
  }
  /** Its lease does not run out while something is done in it or waits for its place there. Call it at the end. */
  #keepAlive(o: OpenTab): () => void {
    let timer: { cancel(): void };
    const again = (): void => {
      timer = this.#p.clock.setTimer(IDLE_MS / 4, () => {
        try {
          this.#touch(o);
        } catch {
          // Nothing could be written in this moment. It is tried twice more before the lease runs out.
        }
        again();
      });
    };
    this.#touch(o);
    again();
    return () => {
      timer.cancel();
      this.#touch(o);
    };
  }
  #touch(o: OpenTab): void {
    o.usedAt = this.#p.clock.now();
    if (this.#all.get(o.id) === o && o.pin === null) this.#p.leases().touch(o.id);
  }
  #note(o: OpenTab): void {
    if (o.hold !== null) return;
    const url = o.page?.url;
    if (url === undefined || url === 'about:blank' || url === o.address || url.startsWith('chrome-error:'))
      return;
    o.address = url;
    // The row is for whoever asks where a tab is. A code of a sign-in stands behind `?` or `#`, and one of the owner anywhere.
    const [plain = ''] = (o.codeAt ?? url).split(/[?#]/, 1);
    if (this.#all.get(o.id) === o) this.#p.leases().note(o.id, { resource: plain.slice(0, 2048) });
  }

  /**
   * A window that the page of `from` has opened (rule 9). Within the limits it gets a lease of its own; else it is
   * closed and counted. `make` looks at the page and throws when it may not stay. Its name is told from the moment it
   * has a lease, since its document can come long after the act that opened it.
   */
  async adopt(from: OpenTab, make: (o: OpenTab) => Promise<PageView>): Promise<boolean> {
    const { runId, space, as, home, chrome, bound, group } = from;
    let mine: OpenTab | null = null;
    try {
      const signal = new AbortController().signal;
      mine = await this.lease({ runId, space, as, home, chrome, bound, group }, { wait: false, signal });
      from.opened.push(mine.id);
      const adopted = mine;
      await this.#made(adopted, () => make(adopted));
      this.#note(mine);
      return true;
    } catch {
      const isGone = mine !== null && this.#all.get(mine.id) !== mine;
      from.opened = from.opened.filter((id) => id !== mine?.id);
      // What somebody closed before its document came was not closed for the limits.
      if (!isGone) from.closed += 1;
      if (mine !== null) await this.release(mine.id);
      return false;
    }
  }

  /** A window that the page of a held tab has opened. False: it may not stay. */
  putAbove(from: OpenTab, view: PageView): boolean {
    if (this.#all.get(from.id) !== from || !isByHand(from) || from.isEnding) return false;
    if (from.above.length >= MOST_ABOVE) return false;
    from.above.push(view);
    view.page.once('close', () => (from.above = from.above.filter((v) => v !== view)));
    return true;
  }
  /** The owner is done there, or the tab closes. */
  async clearAbove(o: OpenTab): Promise<void> {
    const all = o.above;
    o.above = [];
    await Promise.all(all.map((v) => this.#p.pages.close(v)));
  }

  /** The windows that its page has opened and how many were closed at once: each is told one time. */
  windows(o: OpenTab): { popups?: string[]; closedPopups?: number } {
    const popups = o.opened.filter((id) => this.#all.has(id));
    const { closed } = o;
    [o.opened, o.closed] = [[], 0];
    return {
      ...(popups.length === 0 ? {} : { popups }),
      ...(closed === 0 ? {} : { closedPopups: closed }),
    };
  }

  /** Keeps it until then, whatever becomes of its run (rule 11). */
  pin(id: string, until: number, why: PinReason): void {
    const o = this.get(id);
    if (COUNTED.has(why) && this.isPinFull(id))
      throw new XinuError('lease_limit', 'two tabs wait for the owner already', { reason: 'pin_limit' });
    this.#p.leases().pin(id, until);
    o.pin = { why, until };
  }
  /** What the owner did there is not lost while the run waits elsewhere: the tab stays as long as it would have waited. */
  keep(id: string): void {
    const o = this.#all.get(id);
    if (o?.pin != null) o.pin = { ...o.pin, why: 'solved' };
  }
  unpin(id: string): void {
    const o = this.#all.get(id);
    if (o?.pin == null) return;
    o.pin = null;
    o.usedAt = this.#p.clock.now();
    this.#p.leases().unpin(id, IDLE_MS);
    this.line.pass();
  }

  async release(id: string): Promise<void> {
    await this.close(id);
    this.#p.leases().release(id);
  }
  /** Its lease has ended, or ends right after. Resolves when its page is gone, whoever closed it. */
  close(id: string): Promise<void> {
    const o = this.#all.get(id);
    if (o === undefined) return this.#closing.get(id) ?? Promise.resolve();
    this.#all.delete(id);
    if (this.#ends.size >= KEPT_ENDS) this.#ends.delete([...this.#ends.keys()][0] ?? '');
    this.#ends.set(id, { runId: o.runId, address: o.address, labels: labelsOfTab(o) });
    const work = this.#close(o).finally(() => this.#closing.delete(id));
    this.#closing.set(id, work);
    return work;
  }
  /** When the pages of this run that are just closing are gone. A tab leaves the list before its page does. */
  async closed(runId: string | null): Promise<void> {
    const its = [...this.#closing].filter(([id]) => this.#ends.get(id)?.runId === runId);
    await Promise.allSettled(its.map(([, work]) => work));
  }
  async #close(o: OpenTab): Promise<void> {
    this.#p.ended(o);
    // Taken before anything is waited for: a page that comes meanwhile is no longer listed, and would stay open.
    const making = this.#making.get(o);
    try {
      await this.clearAbove(o);
      const page = o.page ?? (await making?.catch(() => null)) ?? null;
      if (page !== null) await this.#p.pages.close(page);
      const rest = this.all.some((x) => x.as === 'public' && x.runId === o.runId);
      if (o.as === 'public' && !rest) await this.#p.pages.endPublic(o.runId);
    } finally {
      // The page is closed before the next one gets its place.
      this.line.leave(o.id);
      // Whoever closed it does not wait for what is made of the empty Chrome.
      if (this.line.held.length === 0) void this.#p.pages.emptied().catch(() => undefined);
    }
  }

  /**
   * Chrome is gone, and nobody asked for it: the leases stand, and what waited for the owner has ended (rule 15). `but`:
   * the tab whose page is being made anew at this moment. It keeps its place, or its new page would stand beside the line.
   */
  lostAll(but?: OpenTab): void {
    const had = this.all.map((o) => o.id);
    this.#without(had);
    this.line.emptied(but?.id);
  }
  #without(ids: readonly string[]): void {
    for (const id of ids) {
      const o = this.#all.get(id);
      if (o === undefined) continue;
      [o.page, o.above] = [null, []];
      if (o.pin !== null || o.hold !== null) this.#p.lost(o);
    }
  }

  /** Every tab and every wish is over: a pause, or the end of the daemon. */
  async endAll(): Promise<void> {
    this.line.stop();
    const all = this.all;
    this.#without(all.map((o) => o.id));
    await Promise.all(all.map((o) => this.release(o.id).catch(() => undefined)));
    await Promise.all(this.#closing.values());
  }
}

/** The owner works in it by hand, and nobody else sees it. */
export const isByHand = (o: Pick<OpenTab, 'hold'>): boolean =>
  o.hold === 'owner_sign_in' || o.hold === 'owner';
/** What the owner has in front of them: the window that came last, or the page itself. */
export const frontOf = (o: OpenTab): PageView | null => o.above.at(-1) ?? o.page;

const wantOf = ({ id, runId, chrome, as }: OpenTab): Want => ({
  ...{ id, runId, chrome, account: as === 'public' ? null : as.account },
});
