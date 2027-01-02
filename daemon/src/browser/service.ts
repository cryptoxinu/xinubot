import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { Labels, SitePage } from '@xinu/proto';
import { withDeadline } from '../clock.ts';
import type { Downloads } from '../engine/downloads.ts';
import { ACTIVE, type Reader, findRun, isPaused, readRun } from '../engine/rows.ts';
import type { Quotas, ResourceLeases } from '../engine/types.ts';
import { Quoted, XinuError, withMore } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import { installIdIn } from '../backup/claim.ts';
import type { Clock } from '../ports.ts';
import type { PolicyChanges } from '../policy/changes.ts';
import { type HomeDevice, isControlSite } from '../policy/hard-blocks.ts';
import { isRuled, onwardOf } from '../policy/onward.ts';
import type { BlobStore, EventRow, Store, Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import type { Http } from '../web/http.ts';
import { AdList } from './ad-list.ts';
import { CodeSites } from './code-sites.ts';
import { endLeft } from '../credentials/rows.ts';
import { type AskMore, type Asker, Challenges } from './challenges.ts';
import type { ChromeStart, Chrome } from './chrome/chrome.ts';
import type { BrowserSystem } from './chrome/system.ts';
import { ChromePages } from './chrome-pages.ts';
import type { BrowserAct, SiteRule } from './classify.ts';
import { TabFiles } from './files.ts';
import type { Place } from '../policy/types.ts';
import { type TheirSite, placeAt, theirSites } from './their-sites.ts';
import {
  type Door,
  type NewSite,
  type SiteChoice,
  chooseSite,
  doorTo,
  endLogin,
  loginToEnd,
} from './new-site.ts';
import { HOLDS_SECRET, STAYS_THERE, isElsewhere, leadsOutOf } from './page/guard.ts';
import { LoginPage, isTraced } from './page/login.ts';
import { ELSEWHERE, type RefusalSeen, refusalText } from './page/refusals.ts';
import type { Judged } from './page/tab.ts';
import { allowedAt } from './press-gate.ts';
import { Profiles } from './profiles.ts';
import { NO_CHROME, Running } from './running.ts';
import { type Seen, type Site, type SiteConnections, Sites, listKey, namedTo, ownRule } from './sites.ts';
import {
  NO_FILE,
  NO_PICTURE,
  type OpenTab,
  type PageView,
  Tabs,
  isByHand,
  labelsOfTab,
  requireNoCode,
} from './tabs.ts';
import type {
  ActResult,
  BlobRef,
  BrowserService,
  ChallengeEnd,
  FormFacts,
  HoldReason,
  PinReason,
  Press,
  QuarantinedFile,
  RefAt,
  Snapshot,
  TabAs,
  TabLease,
} from './types.ts';

/**
 * Whether the browser may work while another account of the Mac is at the screen; off, it answers `host_locked`. On
 * since 2027-01-01 by the owner's decision. Nobody has measured yet that it draws there (question Q11 of spike E3).
 */
const BROWSER_BEHIND_OTHER_SESSION: boolean = true;
const MOST_TABS = 3;
/** Without a good list of advertising hosts three tabs need more memory than there is for them. */
const WITHOUT_LIST = 1;
/** An approval ends after an hour, and its tab a little later. */
const APPROVAL_MS = 65 * 60_000;
const DAY_MS = 24 * 3_600_000;
const AWAKE_S = 180;
const AWAKE_AGAIN_MS = 60_000;
const MOST_LOAD = 1.5;
const MOST_PICTURE = 20 * 1024 ** 2;
const NEVER = new AbortController().signal;
/** So long does the owner wait in Connections for the page to sign in at. */
const OPENING_MS = 90_000;
/** So long does a run wait while the owner signs in from Connections. After that it asks with a card of its own. */
const DOOR_MS = 10 * 60_000;

export interface BrowserParts {
  clock: Clock;
  /** The data folder. */
  folder: string;
  system: BrowserSystem;
  build: string;
  app(): string | null;
  start(o: ChromeStart): Promise<Chrome>;
  store(): Store;
  leases(): ResourceLeases;
  quotas(): Quotas;
  downloads(): Downloads;
  blobs(): BlobStore;
  http(): Pick<Http, 'ask'>;
  helper(): Pick<Helper, 'call'> | null;
  connections(): SiteConnections | null;
  /** Null without a policy: then nobody can be asked for a list. */
  policy(): Pick<PolicyChanges, 'stageFor'> | null;
  /** The load of this Mac for each of its cores. */
  load(): number;
  tell(state: 'ok' | 'degraded' | 'critical', text: string): void;
  failed(what: string, e: unknown): void;
}
/** The page of a site that waits for the owner, with its card. */
export interface OnPage {
  card: string;
  site: SitePage;
  until: number;
}
interface Who {
  bot: string;
  space: string;
}
/** An act as it is asked for, and what has to hold right before it is done. */
export interface Order {
  id: string;
  act: BrowserAct;
  files?: readonly { name: string; data: Uint8Array }[];
  to?: readonly string[];
  sends?: true;
  makesAccount?: true;
  /** What is typed is a code of the owner for this origin: before the first letter the tab is kept to it for good. */
  only?: string;
  talks?: readonly string[];
  /** Whoever asks looks at the page after it, so the page is not read anew here, which would void the look that they have. */
  looksItself?: true;
  /** Called with what the control is at this moment. It throws when that is not what was allowed. */
  check(now: Judged, page: PageView): void | Promise<void>;
}

/** Everything that the browser does for a run, for the owner and for other lanes (07, section 7). */
export class Browser implements BrowserService {
  readonly #p: BrowserParts;
  readonly ads: AdList;
  readonly sites: Sites;
  readonly tabs: Tabs;
  readonly running: Running;
  readonly #profiles: Profiles;
  /** Pages for the owner that are being opened, by the account. */
  readonly #opening = new Map<string, Promise<OnPage>>();
  readonly challenges: Challenges;
  readonly files: TabFiles;
  readonly #pages: ChromePages;
  readonly #codes = new CodeSites(() => this.tabs.all);
  /** Tabs at a site whose advertising the owner lets through. */
  readonly #withAds = new Set<string>();
  /** Origins without encryption that the owner has allowed, for each tab. */
  readonly #plain = new Map<string, Set<string>>();
  /** What the sites that sent this browser away have answered, for each run (R-547). */
  readonly #refused = new Map<string, Map<string, RefusalSeen>>();
  /** The site of the control page for which the owner has signed, by its tab. */
  readonly #ordered = new WeakMap<OpenTab, string>();
  #rules: ((runId: string, origin: string) => SiteRule | null) | null = null;
  readonly #planned: ((runId: string, origin: string, text: string) => boolean)[] = [];
  #isReady = false;
  #begun: Promise<void> | null = null;
  #isRecovered = false;
  /** When somebody last did something in a tab. */
  usedAt = -Infinity;
  #awakeAt = -Infinity;
  #watchers = 0;
  /** Spaces whose browser the owner has taken over: nobody else reads or does anything there. */
  readonly #frozen = new Set<string>();
  /** Which tab was acted on last in a space, for whoever looks (rule 43). */
  readonly #last = new Map<string, string>();
  readonly #listeners = new Set<() => void>();
  readonly #stop = new AbortController();

  constructor(p: BrowserParts) {
    this.#p = p;
    const { clock, folder } = p;
    const store = (): Store => p.store();
    this.ads = new AdList({
      ...{ file: join(folder, 'browser', 'ad-hosts.txt'), clock, http: () => p.http() },
      room: () => p.quotas().assertRoom('browser'),
    });
    this.sites = new Sites({ clock, store, connections: () => p.connections() });
    this.files = new TabFiles({
      ...{ clock, quarantine: join(folder, 'quarantine'), scratch: join(folder, 'run', 'browser') },
      room: () => p.quotas().assertRoom('browser'),
      allowance: () => p.downloads(),
    });
    this.running = new Running({
      ...{ clock, system: p.system, build: p.build, app: () => p.app(), start: (o) => p.start(o) },
      ...{ profiles: join(folder, 'profiles'), downloads: this.files.downloads, tryOut },
      refuses: (host) => this.#withAds.size === 0 && this.ads.has(host),
      mayOpen: (key) => this.sites.mayOpen(key),
      inUse: () => this.tabs.inUse,
      isCalm: () => p.load() < MOST_LOAD,
      lost: () => this.#lost(),
      tell: (state, text) => p.tell(state, text),
    });
    this.#profiles = new Profiles({
      folder: join(folder, 'profiles'),
      clear: (key, how) => this.running.clear(key, how),
      installation: () => p.store().tx((t) => installIdIn(t, clock.now())),
      isThere: (id) =>
        this.#read((r) => r.prepare('SELECT 1 FROM accounts WHERE id = ?').get([id])) !== undefined,
    });
    this.#pages = new ChromePages({
      ...{ clock, running: this.running },
      why: (o, url) => this.#why(o, url),
      whyFrame: (o, url) => this.#codes.why(o, url) ?? this.#ruledOut(o, url, { frame: true }),
      isPlanned: (o, origin, text) => this.isPlanned(o, origin, text),
      siteRule: (o, origin) => this.#ruleOf(o, origin),
      isOfAds: (host) => this.ads.has(host),
      chromeOf: (o) => this.tabs.line.held.find((h) => h.id === o.id)?.chrome ?? o.chrome,
      adopt: (from, make) => this.tabs.adopt(from, make),
      putAbove: (from, view) => {
        const stays = this.tabs.putAbove(from, view);
        if (stays) view.page.once('close', () => this.#changed());
        this.#changed();
        return stays;
      },
      lost: (o) => this.#lost(o),
      born: (page, opener) => this.files.watch(page, opener),
    });
    this.tabs = new Tabs({
      ...{ clock, leases: () => p.leases(), pages: this.#pages },
      most: () => (this.ads.state.good && this.#withAds.size === 0 ? MOST_TABS : WITHOUT_LIST),
      isWatched: () => this.#watchers > 0,
      go: (o, page, url) => this.#go(o, page, url),
      lost: (o) => this.challenges.lost(o.id),
      ended: (o) => {
        this.challenges.lost(o.id, 'superseded');
        this.#withAds.delete(o.id);
        this.#plain.delete(o.id);
        this.#codes.tidy();
        void this.files.ended(o.id).catch((e: unknown) => p.failed('browser.files', e));
        this.#changed();
      },
    });
    this.challenges = new Challenges({
      ...{ clock, store },
      pin: (id, until, why) => this.pin(id, until, why),
      unpin: (id) => this.tabs.unpin(id),
      keep: (id) => this.tabs.keep(id),
      isOver: (o, kind, asked) => (kind === 'challenge' ? this.#isPassed(o) : this.#isSignedIn(o, asked)),
      claim: (t, seen) => this.sites.claim(t, seen) !== null,
    });
  }

  // What must hold before anything opens.

  #read<T>(fn: (r: Reader) => T): T {
    return this.#p.store().readTx(fn);
  }
  whoIs(runId: string): Who {
    const row = this.#read((r) =>
      r
        .prepare(
          'SELECT t.bot, t.space, r.state FROM runs r JOIN threads t ON t.id = r.thread_id WHERE r.id = ?',
        )
        .get([runId]),
    );
    if (row === undefined) throw new XinuError('not_found', 'there is no such run');
    return { bot: String(row['bot']), space: String(row['space']) };
  }
  /** The signed-in site of this tab, when its bot may still use it. Null: a public tab. */
  siteOf(o: OpenTab): Site | null {
    if (o.as === 'public') return null;
    const { runId, space } = o;
    const isSigningIn = isAtDoor(o);
    const site = this.siteFor(o.as.account, { runId, space, ...(isSigningIn ? { signingIn: true } : {}) });
    if (!isSigningIn && o.bound !== null && o.bound !== site.binding)
      throw new XinuError('superseded', 'somebody else is signed in there since: open the site again');
    return site;
  }
  /**
   * The connection, when this run may use it now. For an automation of a bot that uses it in the owner's talks, they are
   * asked once for the list that it needs (R-531).
   */
  siteFor(account: string, o: { runId: string | null; space: string; signingIn?: true }): Site {
    try {
      return this.sites.need(account, o);
    } catch (e) {
      const { runId } = o;
      if (runId !== null && e instanceof XinuError && e.details?.['reason'] === 'needs_list')
        this.#askForList(account, runId);
      throw e;
    }
  }
  #askForList(account: string, runId: string): void {
    const policy = this.#p.policy();
    if (policy === null) return;
    const key = listKey(account);
    this.#p.store().tx((t) => {
      // One question for a connection. The answer "no" stands until the owner changes the list in Settings.
      const asked = t
        .prepare(
          `SELECT 1 FROM proposals p, json_each(p.source, '$.items') i
           WHERE p.kind = 'rule' AND p.state IN ('open', 'rejected') AND json_extract(i.value, '$.key') = ?`,
        )
        .get([key]);
      if (asked !== undefined) return;
      const { threadId, bot, space } = readRun(t, runId);
      const label = String(t.prepare('SELECT label FROM accounts WHERE id = ?').get([account])?.['label']);
      const reason = `Use your login at ${label} also in runs that begin by themselves`;
      const item = { kind: 'thing_setting', key, value: namedTo(t, account) };
      const asks = { threadId, runId, bot, by: bot, reason };
      policy.stageFor(t, [item], asks, { ...NONE, spaces: [space] });
    });
  }
  chooseSite(
    space: string,
    origin: string,
    by: { runId: string; another?: boolean; written?: true },
  ): SiteChoice {
    this.#checkSite(origin);
    // A row can be left from a build that had sites. Without them nobody can sign in to it, so none is chosen or made.
    this.sites.requireThere();
    const add = (t: Tx, namedTo: string[]): string => this.sites.add(t, { space, origin, namedTo });
    return this.#p.store().tx((t) => chooseSite(t, { space, origin, ...by }, add));
  }
  #checkSite(origin: string): void {
    const url = URL.parse(origin);
    if (url?.protocol !== 'https:' || url.origin !== origin)
      throw new XinuError('invalid_argument', 'a site is given as https://name, without a path');
    const why = this.sites.why(url, null);
    if (why !== null) throw new XinuError('policy_blocked', why);
  }
  /** What stands between this run and a login there, and the site as a place that an order of the owner can mean. */
  doorTo(q: NewSite): { door: Door; place: Place | null } {
    this.#checkSite(q.origin);
    return this.#read((r) => ({ door: doorTo(r, q), place: placeAt(r, readRun(r, q.runId), q.origin) }));
  }
  loginToEnd(q: NewSite): SiteChoice {
    this.#checkSite(q.origin);
    return this.#read((r) => loginToEnd(r, q));
  }
  theirSites(runId: string): TheirSite[] {
    return this.#read((r) => theirSites(r, readRun(r, runId)));
  }
  /** The owner wants a login no longer used. Who is signed in there is forgotten with it. */
  endLogin(account: string): void {
    this.#p.store().tx((t) => {
      if (endLogin(t, account)) this.sites.ended(t, account);
    });
  }
  async #mayWork(): Promise<void> {
    if (this.#read(isPaused)) throw new XinuError('paused', 'Xinu Bot is paused');
    // Whoever needs the first tab does not wait for the turn of this module, and what is left over goes before it.
    await this.begin().catch(() => undefined);
    const why = await this.running.whyNow();
    // The owner can help with this one. Any other is over by itself.
    if (why === NO_CHROME) throw new XinuError('unsupported', why, { notYet: 'chrome' });
    if (why !== null) throw new XinuError('tool_failed', why);
    this.#p.quotas().assertRoom('browser');
    if (!this.#isReady) {
      this.#isReady = true;
      this.ads.load();
    }
    void this.ads.refresh(this.#stop.signal);
    if (BROWSER_BEHIND_OTHER_SESSION) return;
    // One that cannot say it is asked again the next time; nothing hangs on its answer but this.
    const s = await this.#p
      .helper()
      ?.call('system.session_state', {})
      .catch(() => null);
    if (s != null && !s.onConsole)
      throw new XinuError('host_locked', 'another account is at the screen of the Mac, so the browser waits');
  }
  /** The owner has seen the sheet for this address, and it was no block of theirs (R-711). It holds for this tab alone. */
  mayControl(o: OpenTab, url: string): void {
    const at = URL.parse(url);
    // Any other approved address says nothing about the control page beside it.
    if (at !== null && isControlSite(at)) this.#ordered.set(o, at.origin);
  }
  #why(o: OpenTab, url: URL): string | null {
    if (o.keepsOut?.(url) === true) return HOLDS_SECRET;
    const ofCode = this.#codes.why(o, url);
    if (ofCode !== null) return ofCode;
    // The site itself can lead there too, once the way has begun.
    if (o.within !== null && isElsewhere(url.href, o.within)) return NOT_THE_WAY;
    let site: Site | null;
    try {
      site = this.siteOf(o);
    } catch (e) {
      return e instanceof XinuError ? e.message : 'this site may not be used now';
    }
    // The owner signs in where the site leads them, which is often another address. No bot is there with them.
    const why = this.sites.why(url, isByHand(o) ? null : site, {
      ...{ ordered: this.#ordered.get(o), home: o.home },
    });
    if (why !== null) return why;
    if (url.protocol === 'http:' && this.#plain.get(o.id)?.has(url.origin) !== true)
      return 'it is not encrypted; the owner can allow it';
    return this.#ruledOut(o, url);
  }
  /** What a rule of the owner for the work of this run says to it (R-606). It binds the bot, and no hand of the owner. */
  #ruledOut(o: OpenTab, url: URL, as: { frame?: true } = {}): string | null {
    const { runId } = o;
    const isTheirs = o.hold === 'owner' || o.hold === 'owner_sign_in' || this.#frozen.has(o.space);
    if (runId === null || isTheirs) return null;
    const by = { runId, stepId: '', tool: 'browser', operation: 'open' };
    try {
      return this.#read((r) => onwardOf(r, by, url, this.#p.clock.now(), as))?.why ?? null;
    } catch (e) {
      // The page asks from outside of any call, and not to know the rules is not to have none.
      this.#p.failed('browser.rules', e);
      return 'the rules of the owner for this work could not be read';
    }
  }
  /**
   * Nothing is read or done on a page that a rule forbids, nor beside a frame of such a site: it may have been loaded by
   * the owner, or before they gave the rule. Every other way there is closed when the address is asked for.
   */
  #requireRuled(o: OpenTab, page: PageView): void {
    const { runId } = o;
    if (runId === null || !this.#read((r) => isRuled(r, runId, this.#p.clock.now()))) return;
    const seen = new Set<string>();
    const why = (address: string, as: { frame?: true }): string | null => {
      const url = URL.parse(address);
      if (url === null || !/^https?:$/.test(url.protocol) || seen.has(url.origin)) return null;
      seen.add(url.origin);
      return this.#ruledOut(o, url, as);
    };
    const ofPage = why(page.url, {});
    if (ofPage !== null) throw new XinuError('policy_blocked', `this page is not used: ${ofPage}`);
    const ofFrame = page.frameUrls.map((u) => why(u, { frame: true })).find((w) => w !== null);
    if (ofFrame !== undefined)
      throw new XinuError(
        'policy_blocked',
        `a frame of this page shows another site: ${ofFrame}. Opened again, the page comes without it`,
      );
  }
  #ruleOf(o: OpenTab, origin: string): SiteRule {
    const own = this.#read((r) => ownRule(r, origin));
    const given = o.runId === null ? null : (this.#rules?.(o.runId, origin) ?? null);
    const allow = [...allowedAt(origin, [...(own.allow ?? []), ...(given?.allow ?? [])])];
    return {
      ...(own.alwaysAsk === true || given?.alwaysAsk === true ? { alwaysAsk: true } : {}),
      ...(allow.length === 0 ? {} : { allow }),
    };
  }

  /** Code fixed this text for this site before any page was read (R-378). */
  isPlanned(o: OpenTab, origin: string, text: string): boolean {
    const { runId } = o;
    return runId !== null && this.#planned.some((knows) => knows(runId, origin, text));
  }

  // Tabs.

  async take(
    w: { runId: string | null; space: string; as: TabAs; home?: HomeDevice; signingIn?: true },
    o: { wait?: boolean; signal?: AbortSignal } = {},
  ): Promise<OpenTab> {
    const { runId, space, as, home } = w;
    const mine = (): Site | null =>
      as === 'public'
        ? null
        : this.siteFor(as.account, { runId, space, ...(w.signingIn ? { signingIn: true } : {}) });
    mine();
    await this.#mayWork();
    // Nobody works in the folder of an account before what a restore or a removal left there is gone.
    if (as !== 'public') await this.#profiles.ready();
    const { signal = NEVER } = o;
    // Whoever has every tab itself would wait for itself.
    const wait = o.wait !== false && !(runId !== null && this.tabs.isFullOf(runId));
    // It can have been paused or removed meanwhile, and a tab that is listed is closed by that.
    const site = mine();
    const chrome = site === null ? space : this.sites.profileOf(site);
    const bound = site?.binding ?? null;
    this.#giveWay(() => this.tabs.isShort(1));
    const tab = await this.tabs.lease({ runId, space, as, home, chrome, bound }, { wait, signal });
    this.#changed();
    return tab;
  }

  /** Does something in a tab, after what has to hold for it. An account is looked at again after an hour (rule 40). */
  #in<T>(o: OpenTab, act: (page: PageView) => Promise<T>, more: InTab = {}): Promise<T> {
    // A look at a check for which only the owner can do something is no work of a run (rule 3).
    if (more.asOwner !== true) {
      this.#stayAwake(o);
      if (o.pin?.why === 'solved') this.tabs.unpin(o.id);
    }
    this.usedAt = this.#p.clock.now();
    const done = this.tabs.use(
      o,
      async (page) => {
        if (more.asOwner !== true) this.#requireFree(o);
        if (o.runId !== null) this.#last.set(o.space, o.id);
        const site = this.siteOf(o);
        if (site !== null && more.opens !== true && more.asOwner !== true && !this.sites.isKnown(site)) {
          const { url } = page;
          await this.#identify(o, site, page);
          if (site.identity !== null) {
            await this.#go(o, page, url);
            o.reopened = true;
          }
        }
        if (more.opens !== true && more.asOwner !== true) this.#requireRuled(o, page);
        return act(page);
      },
      { signal: this.#stop.signal, ...more },
    );
    // The page knows its words and not whose session it stands in.
    return done.catch((e: unknown) => {
      throw e instanceof Quoted && e.labels === undefined ? new Quoted(e, labelsOfTab(o)) : e;
    });
  }
  /** The owner can take over at any moment, also while something waits for a control of the page. */
  #requireFree(o: OpenTab): void {
    if (this.#frozen.has(o.space))
      throw new XinuError('conflict', 'the owner has the browser now', { reason: 'owner_in_control' });
  }
  /** The same for this one tab: whoever takes it waits for an act that is under way, which then does nothing more in it. */
  #requireUntaken(o: OpenTab): void {
    this.#requireFree(o);
    if (o.hold !== null)
      throw new XinuError('lease_limit', 'something else works in this tab now', { reason: o.hold });
  }
  async #identify(o: OpenTab, site: Site, page: PageView): Promise<void> {
    try {
      await this.sites.identify(site, page);
    } catch (e) {
      // Of somebody else's session nothing is left to be read.
      if (!(e instanceof XinuError && e.code === 'challenge')) {
        await page.page.goto('about:blank').catch(() => undefined);
        o.address = '';
      }
      throw e;
    }
  }
  /** Opens an address in the page, with whatever has to be known before (rules 24, 25 and 40). */
  async #go(o: OpenTab, page: PageView, url: string): Promise<void> {
    const to = URL.parse(url);
    if (to === null) throw new XinuError('invalid_argument', 'this is no address');
    // Beside a code at this site the tab may show it as well, once it is kept there like the other one.
    const isBeside = this.#codes.isBeside(o, to);
    if (isBeside) o.codeAt = to.origin;
    const why = this.#why(o, to);
    if (why !== null) {
      if (isBeside) o.codeAt = null;
      throw new XinuError('policy_blocked', `not opened: ${why}`, { address: url.slice(0, 500) });
    }
    if (o.codeAt !== null && page.keptTo !== o.codeAt) await page.keepTo(o.codeAt);
    const site = this.siteOf(o);
    const isSigningIn = isAtDoor(o);
    if (site !== null && !isSigningIn) await this.#identify(o, site, page);
    if (o.within !== null) await page.keepWithin(o.within);
    if (this.#read((r) => ownRule(r, to.origin)).ads) this.#withAds.add(o.id);
    else this.#withAds.delete(o.id);
    try {
      await page.open(url);
    } catch (e) {
      // It leads away from the site of the account, as it does when the session is over.
      const isAway = e instanceof XinuError && e.code === 'policy_blocked' && e.details?.['address'] !== url;
      if (site === null || isSigningIn || !isAway) throw e;
      this.sites.signedOut(site.account);
      throw new XinuError(
        'needs_sign_in',
        `${site.label} leads to another address: it may want a new sign-in`,
      );
    }
    if (site !== null && !isSigningIn && (await page.asksForPassword())) {
      this.sites.signedOut(site.account);
      throw new XinuError('needs_sign_in', `${site.label} asks for a password: use sign_in`);
    }
    o.title = await page.title();
  }

  /**
   * Until `work` is over this tab reaches `origin` alone: its page goes nowhere else, whoever leads it, and nothing that a
   * script of it sends does. `work` does not begin where that cannot be had, nor where somebody is signed in: what a site
   * keeps at work beside its pages is not stopped there, since those pages may need it. Nor does it beside another page of
   * this run, which could be on its way to the site, and none opens there before it is over.
   */
  async within<T>(o: OpenTab, origin: string, work: () => Promise<T>): Promise<T> {
    await this.tabs.closed(o.runId);
    this.#codes.requireAloneOnWay(o, origin);
    // Nothing is waited for in between, so from here on no other tab of the run begins to open the site.
    o.within = origin;
    try {
      await this.#in(o, async (page) => {
        await page.keepWithin(origin);
        // Only now, since a window that the page has opened meanwhile can still be there.
        this.#codes.requireNoStray(o, await page.others(), origin);
      });
      return await work();
    } finally {
      o.within = null;
      // A page that is gone has nothing to let out, and one that does not hear it stays as it is.
      await o.page?.letOut().catch(() => undefined);
    }
  }
  /** Opens an address in this tab and reads it. */
  visit(o: OpenTab, url: string, more: { signal?: AbortSignal; plain?: true } = {}): Promise<Snapshot> {
    const origin = URL.parse(url)?.origin;
    if (more.plain === true && origin !== undefined)
      this.#plain.set(o.id, new Set([...(this.#plain.get(o.id) ?? []), origin]));
    const host = URL.parse(url)?.host ?? '';
    if (this.challenges.isTooMany(o.runId, host))
      throw new XinuError('challenge', `this site asked for a person three times. ${ELSEWHERE}`);
    const refusal = this.#refused.get(o.runId ?? '')?.get(host);
    if (refusal !== undefined) throw new XinuError('tool_failed', refusalText(host, refusal));
    return this.#in(
      o,
      async (page) => {
        await this.#go(o, page, url);
        return this.#seen(o, page);
      },
      { opens: true, ...(more.signal === undefined ? {} : { signal: more.signal }) },
    );
  }
  async #seen(o: OpenTab, page: PageView, at: { scope?: string; offset?: number } = {}): Promise<Snapshot> {
    const { refusal, ...seen } = await page.snapshot(at);
    o.title = seen.title;
    const { reopened } = o;
    o.reopened = false;
    this.#changed();
    // Where the owner is signed in, 403 is the answer for one page that is not theirs.
    const isOver = refusal !== undefined && (o.as === 'public' || refusal.status !== 403);
    if (isOver && o.runId !== null) {
      const ofRun = this.#refused.get(o.runId) ?? new Map<string, RefusalSeen>();
      this.#refused.set(o.runId, ofRun.set(URL.parse(seen.url)?.host ?? '', refusal));
    }
    return { ...seen, tab: o.id, ...(reopened ? { reopened: true } : {}), ...(isOver ? { refusal } : {}) };
  }
  look(o: OpenTab, at: { scope?: string; offset?: number; signal?: AbortSignal } = {}): Promise<Snapshot> {
    const { signal } = at;
    const where = {
      ...(at.scope === undefined ? {} : { scope: at.scope }),
      ...(at.offset === undefined ? {} : { offset: at.offset }),
    };
    return this.#in(
      o,
      async (page) => ({ ...(await this.#seen(o, page, where)), ...this.tabs.windows(o) }),
      signal === undefined ? {} : { signal },
    );
  }

  /** What the act is by the snapshot it names, at once and without a question to the page. */
  judged(o: OpenTab, id: string, act: BrowserAct): Judged {
    if (o.page === null) throw new XinuError('stale_reference', 'the page is gone: take a new snapshot');
    return o.page.judged(id, act);
  }
  judge(o: OpenTab, id: string, act: BrowserAct, signal: AbortSignal): Promise<Judged> {
    return this.#in(o, (page) => page.judgedNow(id, act), { signal });
  }
  /** A check in the page stands before what this act would send (rule 30). */
  standsBefore(o: OpenTab, id: string, act: BrowserAct): boolean {
    const { page } = o;
    if (page?.challenge?.kind !== 'embedded' || page.challenge.solved) return false;
    const { facts } = page.judged(id, act);
    return (
      facts?.submits === true || (act.kind === 'key' && act.key === 'Enter' && facts?.form !== undefined)
    );
  }
  isStillUnsolved(o: OpenTab): Promise<boolean> {
    return this.#in(o, (page) => page.isUnsolved());
  }

  /** Judges it anew, asks whoever allowed it, and does it. Nothing comes between the three. */
  carry(o: OpenTab, order: Order, signal: AbortSignal = NEVER): Promise<ActResult & { seen?: Snapshot }> {
    const { id, act, files = [] } = order;
    return this.#in(
      o,
      async (page) => {
        // Once before the page is touched at all, and once more when the pointer is there.
        const check = async (): Promise<void> => {
          const now = await page.judgedNow(id, act);
          this.#requireUntaken(o);
          requireInside(order.only ?? o.codeAt, now, page.url, act);
          await order.check(now, page);
          // The owner can have taken over while it was looked at.
          this.#requireUntaken(o);
          if (o.within !== null) this.#codes.requireNoneThere(o, o.within);
        };
        // Whatever says no here says it before the page was given anything, and its error carries that proof.
        const paths = await check()
          .then(async () => {
            if (order.only !== undefined) await this.#keepCodeIn(o, page, order.only);
            return files.length === 0 ? [] : this.files.lay(o.id, files);
          })
          .catch((e: unknown) => {
            throw e instanceof XinuError ? withMore(e, { applied: false }) : e;
          });
        const done = await page.act(id, act, paths, check, {
          ...(order.to === undefined ? {} : { to: order.to }),
          ...(order.sends === undefined ? {} : { sends: order.sends }),
          ...(order.makesAccount === undefined ? {} : { makesAccount: order.makesAccount }),
          ...(order.talks === undefined ? {} : { talks: order.talks }),
        });
        if (this.siteOf(o) !== null && done.outcome === 'navigated' && (await page.asksForPassword()))
          this.#endedSession(o);
        const isNews = done.outcome === 'navigated' || (page.mayAsk && order.looksItself !== true);
        const seen = isNews ? { seen: await this.#seen(o, page) } : {};
        o.title = await page.title();
        return { ...done, url: page.url, title: o.title, ...seen, ...this.tabs.windows(o) };
      },
      { signal },
    );
  }
  /** Said of the tab first, so that a page which comes anew meanwhile is kept there too. */
  async #keepCodeIn(o: OpenTab, page: PageView, origin: string): Promise<void> {
    if (o.codeAt !== null && o.codeAt !== origin) throw new XinuError('policy_blocked', STAYS_THERE);
    await this.tabs.closed(o.runId);
    this.#codes.requireAlone(o, origin);
    // Nothing is waited for in between, so from the one to the other no page of the site comes.
    this.#codes.add(o, origin);
    o.codeAt = origin;
    await page.keepTo(origin);
    // Only now, since a window that the page has opened meanwhile can still be there.
    this.#codes.requireNoStray(o, await page.others());
  }
  /** Whether `within` could begin at this origin now, as far as other tabs are concerned. */
  isAloneAt(o: OpenTab, origin: string): boolean {
    return this.#codes.isAloneOnWay(o, origin);
  }
  /** Before the owner is asked for a code: throws while no code could be typed there. */
  requireAlone(o: OpenTab, origin: string): void {
    this.#codes.requireAlone(o, origin);
  }
  #endedSession(o: OpenTab): never {
    if (o.as !== 'public') this.sites.signedOut(o.as.account);
    throw new XinuError('needs_sign_in', 'the site asks for a password now: use sign_in');
  }
  fetch(o: OpenTab, order: Order, signal: AbortSignal = NEVER): Promise<QuarantinedFile> {
    return this.#in(
      o,
      async (page) => {
        requireNoCode(o, NO_FILE);
        const check = async (): Promise<void> => {
          const now = await page.judgedNow(order.id, order.act);
          this.#requireFree(o);
          requireInside(o.codeAt, now, page.url, order.act);
          await order.check(now, page);
          this.#requireFree(o);
        };
        await check();
        return this.files.take(page, o.runId ?? 'owner', () => page.act(order.id, order.act, [], check));
      },
      { signal },
    );
  }
  shoot(o: OpenTab, at?: RefAt, signal: AbortSignal = NEVER): Promise<BlobRef> {
    return this.#in(
      o,
      async (page) => {
        requireNoCode(o, NO_PICTURE);
        return this.#kept(o, await page.picture(at), 'image/png');
      },
      { signal },
    );
  }
  async #kept(o: OpenTab, bytes: Uint8Array, mediaType: string): Promise<BlobRef> {
    const about = { mediaType, origin: 'untrusted' as const, labels: this.labelsOf(o) };
    const { sha256, size } = await this.#p
      .blobs()
      .put(Readable.from([bytes]), { ...about, maxBytes: MOST_PICTURE });
    return { sha256, size, mediaType };
  }
  labelsOf(o: OpenTab): Labels {
    return labelsOfTab(o);
  }
  async drop(o: OpenTab): Promise<void> {
    await this.tabs.release(o.id);
  }

  // The owner's part.

  async #isPassed(o: OpenTab): Promise<boolean> {
    return this.#in(
      o,
      async (page) => {
        const seen = await page.snapshot();
        return seen.challenge === undefined || seen.challenge.solved;
      },
      { holder: true, asOwner: true },
    );
  }
  async #isSignedIn(o: OpenTab, asked: Asker): Promise<boolean | Seen> {
    // While code types there, it alone says how that ended.
    if (asked === null || o.hold === 'fill') return false;
    const isAtWork = (): boolean => this.#frozen.has(o.space) || o.above.length > 0;
    return this.#in(
      o,
      async (page) => {
        const site = this.siteOf(o);
        // The page stands still under the hands of the owner: a run that asks only looks at what is there.
        if (asked === 'run') {
          if (isAtWork() || site === null) return false;
          return (await this.sites.see(site, page, { moves: false })) ?? false;
        }
        if (site === null) return true;
        const seen = await this.sites.see(site, page);
        if (seen !== null) return seen;
        // Back from where the site shows who somebody is.
        if (site.identity !== null) await page.open(site.signInUrl);
        return false;
      },
      { stays: asked === 'run', holder: true, asOwner: true },
    );
  }
  /** Opens the page to sign in at, for the owner alone: nobody reads it (rules 32 and 33). */
  async bySignIn(o: OpenTab, site: Site, signal: AbortSignal): Promise<{ cardId: string; until: number }> {
    if (isTraced())
      throw new XinuError('unsupported', 'nobody signs in while each message to the browser is written down');
    // Whoever was signed in there is so no more, whatever becomes of this one.
    this.sites.begins(site.account);
    [o.hold, o.address, o.title] = ['owner_sign_in', site.signInUrl, ''];
    const attempt = o.typed;
    o.typed = null;
    const typed = await this.#in(
      o,
      async (page) => {
        const alone = attempt === null ? null : await page.watched();
        await page.open(site.signInUrl);
        alone?.opened();
        // A page that does not say whether it asks for a login counts as one that does.
        if (attempt === null || alone === null || (await page.asksToSignIn().catch(() => 'form')) !== null)
          return null;
        return { attempt, isUntouched: async () => o.page === page && (await alone.holds()) };
      },
      { opens: true, holder: true, asOwner: true, signal },
    );
    await this.#toFront(o);
    const { cardId, until, end } = this.challenges.signIn(o, site, typed);
    // No run takes the page over at the end.
    if (o.runId === null) void end.promise.then(() => this.#leaveDoor(o));
    return { cardId, until };
  }
  #leaveDoor(o: OpenTab): void {
    // While code is still at work in it, `lighten` comes back here.
    if (o.runId !== null || o.hold === 'fill' || this.challenges.isWaiting(o.id)) return;
    void this.drop(o).catch((e: unknown) => this.#p.failed('browser.close', e));
  }
  /**
   * The owner signs in from Connections, and no bot has asked for it. The page of a run that waits for the same is that one.
   * Whoever asks twice gets one page.
   */
  openDoor(account: string, space: string): Promise<OnPage> {
    const there = this.#opening.get(account);
    if (there !== undefined) return there;
    const work = this.#openDoor(account, space).finally(() => this.#opening.delete(account));
    this.#opening.set(account, work);
    return work;
  }
  async #openDoor(account: string, space: string): Promise<OnPage> {
    const waits = this.atDoor(account);
    if (waits !== null) return waits;
    const late = new AbortController();
    const signal = AbortSignal.any([late.signal, this.#stop.signal]);
    const open = async (): Promise<OnPage> => {
      const tab = await this.take({ runId: null, space, as: { account }, signingIn: true }, { signal });
      try {
        await this.bySignIn(tab, this.siteFor(account, { runId: null, space, signingIn: true }), signal);
        signal.throwIfAborted();
        return this.atDoor(account) ?? gone();
      } catch (e) {
        await this.drop(tab);
        throw e;
      }
    };
    return withDeadline(this.#p.clock, OPENING_MS, open(), () => {
      const why = new XinuError('timeout', 'the page did not open in time');
      late.abort(why);
      return why;
    });
  }
  /** The owner signs in there just now, from Connections: whoever needs the same account waits for that. */
  async doorOver(account: string, signal: AbortSignal): Promise<void> {
    const w = this.challenges.atAccount(account);
    if (w === null || w.tab.runId !== null) return;
    const ended = Promise.withResolvers<never>();
    const end = (): void => ended.reject(signal.reason);
    signal.addEventListener('abort', end, { once: true });
    await withDeadline(
      this.#p.clock,
      DOOR_MS,
      Promise.race([w.end.promise, ended.promise]),
      () => new Error('late'),
    )
      .catch(() => undefined)
      .finally(() => signal.removeEventListener('abort', end));
    signal.throwIfAborted();
  }
  /** For whoever asks once more, while the browser may still be starting. */
  async doorNow(account: string): Promise<OnPage | null> {
    return (await this.#opening.get(account)) ?? this.atDoor(account);
  }
  /** What waits there for the owner now. */
  atDoor(account: string): OnPage | null {
    const w = this.challenges.atAccount(account);
    if (w === null) return null;
    const { tab, cardId: card, until } = w;
    const row = this.#read((r) =>
      r
        .prepare("SELECT json_extract(body, '$.site') AS site FROM cards WHERE id = ? AND state = 'open'")
        .get([card]),
    );
    if (typeof row?.['site'] !== 'string' || !this.tabs.all.includes(tab)) return null;
    return { card, site: JSON.parse(row['site']) as SitePage, until };
  }
  /**
   * The bot gets the tab with a page of the site that was loaded after the sign-in, and with nothing of before. Where code
   * typed the login it gets the page that was looked at then, or an empty one: another could tell the password back.
   * Throws when that cannot be done, and then the tab is gone.
   */
  async signedIn(o: OpenTab): Promise<void> {
    o.isEnding = true;
    try {
      await this.tabs.clearAbove(o);
      await this.#in(
        o,
        async (page) => {
          const site = this.siteOf(o);
          if (o.covered !== null) await this.#stays(o, page);
          // The page that shows the name was opened for that a moment ago.
          else if (site !== null && !(site.identity !== null && this.sites.isKnown(site)))
            await this.#toPage(site, page, `${site.origin}/`);
          await new LoginPage(page, this.#p.clock).forgetWay();
        },
        { opens: true, holder: true, asOwner: true },
      );
      // One that came while the page was loaded.
      await this.tabs.clearAbove(o);
      // The last look, and no wait lies between it and the tab of the bot.
      await this.#in(
        o,
        async (page) => {
          if (o.covered !== null) await this.#stays(o, page);
          o.covered = null;
          o.bound = this.siteOf(o)?.binding ?? null;
          if (o.hold === 'owner_sign_in') o.hold = null;
        },
        { stays: true, holder: true, asOwner: true },
      );
    } catch (e) {
      await this.drop(o).catch(() => undefined);
      throw e;
    } finally {
      o.isEnding = false;
    }
    await this.#in(o, () => Promise.resolve());
  }
  /** The covered document stands there, or an empty one in its place. Throws when neither can be shown. */
  async #stays(o: OpenTab, page: PageView): Promise<void> {
    const login = new LoginPage(page, this.#p.clock);
    for (let n = 0; n < 3; n++) {
      if ((await login.document()) === o.covered) return;
      await page.page.goto('about:blank');
      await login.forgetWay();
      o.covered = await login.document();
    }
    throw new XinuError('tool_failed', 'the page does not stand still');
  }
  async #toPage(site: Site, page: PageView, url: string): Promise<void> {
    const isThere = await page.open(url).then(
      () => site.origins.has(page.origin),
      () => false,
    );
    if (!isThere) await page.page.goto('about:blank');
  }

  /**
   * The tab for the one module that types a login (L18a): from here on nobody sees it or does anything in it, a bot, a
   * viewer and the owner alike, and nothing that began before goes on in it. `opens`: it is led to its address after this, so
   * a tab that nobody has used yet gets its page now.
   */
  async darken(o: OpenTab, { opens = false }: { opens?: boolean } = {}): Promise<void> {
    if (this.#frozen.has(o.space))
      throw new XinuError('conflict', 'the owner has the browser now', { reason: 'owner_in_control' });
    if (o.hold !== null && o.hold !== 'owner_sign_in')
      throw new XinuError('lease_limit', 'somebody holds this tab', { reason: o.hold });
    const before = o.hold;
    // Another login goes into it now.
    o.typed = null;
    o.hold = 'fill';
    this.#changed();
    try {
      await o.queue;
      await this.tabs.clearAbove(o);
      await this.inDark(o, (page) => new LoginPage(page, this.#p.clock).stopPictures(), { opens });
    } catch (e) {
      this.lighten(o, before);
      throw e;
    }
  }
  /** Code looks at the page while the owner signs in there. It says nothing of it but what the page asks for. */
  readBySignIn<T>(o: OpenTab, act: (page: PageView) => Promise<T>): Promise<T> {
    return this.#in(o, act, { stays: true, holder: true, asOwner: true });
  }
  /** Since the last call the page wanted to go to an address that would have carried what was typed. */
  wasKeptOut(o: OpenTab): boolean {
    return o.page?.guard.take().refused?.why === HOLDS_SECRET;
  }
  /**
   * `act` is code of ours, and nothing that it gives back is of the page. A page that went is not opened again for it, unless
   * it `opens` the tab: then an empty one will do.
   */
  inDark<T>(
    o: OpenTab,
    act: (page: PageView) => Promise<T>,
    { opens = false }: { opens?: boolean } = {},
  ): Promise<T> {
    if (o.hold !== 'fill') throw new XinuError('conflict', 'this tab is not held for a sign-in');
    return this.#in(o, act, { opens, stays: !opens, holder: true, asOwner: true });
  }
  /**
   * The cover of the sign-in: a page of the site, loaded anew, in place of everything that was typed into. It is empty
   * when that does not open or when `isBad` says that it still shows what nobody may read. It throws when nobody can say
   * what stands there now.
   */
  async cover(
    o: OpenTab,
    site: Site,
    url: string,
    isBad: (page: PageView) => Promise<boolean>,
  ): Promise<void> {
    await this.inDark(o, async (page) => {
      const login = new LoginPage(page, this.#p.clock);
      await this.#toPage(site, page, url);
      const looked = await login.document();
      const isEmpty = (await page.holdsPassword()) || (await isBad(page));
      if (isEmpty) await page.page.goto('about:blank');
      page.guard.take();
      await login.forgetWay();
      let covered = await login.document();
      // It went on by itself meanwhile, and nobody has looked at what stands there now.
      if (!isEmpty && covered !== looked) {
        await page.page.goto('about:blank');
        await login.forgetWay();
        covered = await login.document();
      }
      o.covered = covered;
    });
  }
  /** The site said in clear words that a login is wrong. */
  refused(account: string): void {
    this.#p.store().tx((t) => {
      this.sites.refused(t, account);
    });
  }
  /** The end of the dark. The tab is the owner's again, to sign in by hand, or nobody's. */
  lighten(o: OpenTab, to: 'owner_sign_in' | null): void {
    if (o.hold === 'fill' && to === null && o.as !== 'public') o.bound = this.#boundOf(o.as.account);
    if (o.hold === 'fill') o.hold = to;
    o.keepsOut = null;
    this.#changed();
    this.#leaveDoor(o);
  }

  #boundOf(account: string): number | null {
    const row = this.#read((r) => r.prepare('SELECT binding FROM accounts WHERE id = ?').get([account]));
    return row === undefined ? null : Number(row['binding']);
  }

  /** Whether the right person is signed in there already. Nothing of the page is told. */
  async isSignedIn(o: OpenTab, site: Site, signal: AbortSignal): Promise<boolean> {
    if (!site.isSignedIn) return false;
    const look = async (page: PageView): Promise<boolean> => {
      if (site.identity !== null) {
        await this.#identify(o, site, page);
        return true;
      }
      await this.#go(o, page, site.signInUrl);
      return (await page.asksToSignIn()) === null;
    };
    try {
      return await this.#in(o, look, { opens: true, signal });
    } catch (e) {
      if (e instanceof XinuError && e.code === 'needs_sign_in') return false;
      throw e;
    }
  }
  /** One card for the check on this page; the bot sends nothing to it until it is over. */
  async byOwner(o: OpenTab): Promise<{ cardId: string; until: number }> {
    const { cardId, until } = this.challenges.ask(o);
    await this.#toFront(o);
    return { cardId, until };
  }
  /** Of the tabs in its window. The window itself stays where it is (rule 43). */
  async #toFront(o: OpenTab): Promise<void> {
    this.#last.set(o.space, o.id);
    await o.page?.page.bringToFront().catch(() => undefined);
    this.#changed();
  }

  // What happens beside a run.

  #lost(but?: OpenTab): void {
    this.sites.forget();
    this.tabs.lostAll(but);
    this.#changed();
  }
  /** The daemon calls it with what was committed. */
  saw(events: readonly EventRow[]): void {
    for (const e of events) {
      if (e.type === 'connection.changed') {
        const { accountId } = e.payload as { accountId: string };
        queueMicrotask(() => this.rightsChanged(accountId));
      }
      if (e.type === 'system.paused')
        void this.pause().catch((x: unknown) => this.#p.failed('browser.pause', x));
      if (e.type !== 'run.state') continue;
      const { runId, state, needs } = e.payload as { runId: string; state: string; needs?: string };
      const mine = this.tabs.ofRun(runId);
      if (mine.length === 0 && ACTIVE.includes(state as never)) continue;
      // After the transaction whose events these are.
      queueMicrotask(() => this.#follow(runId, state, needs));
    }
  }
  /**
   * An account was paused or removed or became another one, or the owner changed who may use it. A tab whose run may no more
   * is closed at once, and with it the card and the login that somebody was about to give there (R-619).
   */
  rightsChanged(account: string | null = null): void {
    for (const o of this.tabs.all) {
      if (o.as === 'public' || (account !== null && o.as.account !== account)) continue;
      if (this.#mayStay(o, o.as.account)) continue;
      void this.drop(o).catch((e: unknown) => this.#p.failed('browser.close', e));
    }
  }
  #mayStay(o: OpenTab, account: string): boolean {
    const { runId, space, bound } = o;
    try {
      // That nobody is signed in is said to whoever uses the tab next.
      const { binding } = this.sites.need(account, { runId, space, signingIn: true });
      return isAtDoor(o) || bound === null || bound === binding;
    } catch (e) {
      if (!(e instanceof XinuError)) this.#p.failed('browser.rights', e);
      return false;
    }
  }
  /** Every page of this account is closed, whoever has it. */
  async endAccount(account: string): Promise<void> {
    this.sites.forget(account);
    const mine = this.tabs.all.filter((o) => o.as !== 'public' && o.as.account === account);
    await Promise.all(mine.map((o) => this.drop(o)));
  }
  /** Nothing is left of who was signed in there. No other account is touched. */
  async forgetAccount(account: string, space: string): Promise<void> {
    const profile = this.sites.profileOf({ space, account });
    await this.endAccount(account);
    this.tabs.line.vacate(profile);
    await this.#profiles.ready();
    await this.running.clear(profile);
  }

  #follow(runId: string, state: string, needs: string | undefined): void {
    try {
      const isActive = ACTIVE.includes(state as never);
      if (!isActive) this.files.forget(runId);
      if (!isActive) this.#refused.delete(runId);
      if (!isActive) this.#codes.over(runId);
      for (const o of this.tabs.ofRun(runId)) {
        // The page of an errand can be the owner's by now. The errand lets go of it itself, or its pin runs out.
        if (!isActive && o.pin?.why === 'errand') continue;
        if (!isActive) void this.drop(o).catch((e: unknown) => this.#p.failed('browser.close', e));
        else if (needs === 'approval' && o.pin === null)
          this.tabs.pin(o.id, this.#p.clock.now() + APPROVAL_MS, 'approval');
        else if (needs !== 'approval' && o.pin?.why === 'approval') this.tabs.unpin(o.id);
      }
      if (!isActive) this.#giveWay(() => this.tabs.isShort());
    } catch (e) {
      this.#p.failed('browser.follow', e);
    }
  }
  /** Within two seconds nothing of it is left (rule 16). */
  async pause(): Promise<void> {
    // Both are heard from the beginning: one that fails while the other is at work would stop the daemon.
    const ends = await Promise.allSettled([this.running.close({ atOnce: true }), this.tabs.endAll()]);
    this.sites.forget();
    this.#changed();
    for (const e of ends) if (e.status === 'rejected') throw e.reason;
  }
  #stayAwake(o: OpenTab): void {
    const now = this.#p.clock.elapsed();
    if (o.runId === null || now - this.#awakeAt < AWAKE_AGAIN_MS) return;
    this.#awakeAt = now;
    void this.#p
      .helper()
      ?.call('system.keep_awake', { on: true, reason: 'run', ttlSeconds: AWAKE_S })
      .catch(() => undefined);
  }
  /**
   * The cards and the sign-ins that the last process had under way have their end, also while everything is paused. Once, and
   * before the first tab.
   */
  recover(): void {
    if (this.#isRecovered) return;
    this.challenges.begin((t) => {
      endLeft(t, this.#p.clock.now());
    });
    this.#isRecovered = true;
  }
  /** Clears away what the last process has left, once, before the first tab. */
  begin(): Promise<void> {
    return (this.#begun ??= this.#begin());
  }
  async #begin(): Promise<void> {
    // First of all: a run that goes on by its card asks how its sign-in went.
    this.recover();
    // Pinned ones of a process that is gone: their pages went with it.
    const left = this.#read((r) => r.prepare("SELECT id FROM leases WHERE kind = 'tab'").all());
    for (const { id } of left) this.#p.leases().release(String(id));
    await Promise.all([this.running.tidy(), this.files.tidy(this.#p.clock.now(), true)]);
    // While nobody can sign in anywhere there is nothing to put in order.
    if (this.#p.connections() !== null)
      await this.#profiles.ready().catch((e: unknown) => this.#p.failed('browser.profiles', e));
  }
  async stop(deadline: number, begun: Promise<void> | null = null): Promise<void> {
    this.#stop.abort(new XinuError('tool_failed', 'the browser is off'));
    this.challenges.stop();
    const { clock } = this.#p;
    try {
      await this.running.stop(deadline);
    } finally {
      const left = Math.max(0, deadline - clock.now());
      await withDeadline(
        clock,
        left * 0.9,
        Promise.all([begun, this.tabs.endAll()]),
        () => new XinuError('timeout', 'the browser did not finish closing its tabs'),
      );
    }
  }

  // The view of L54: which tab, and whether somebody looks.

  onChange(fn: () => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }
  #changed(): void {
    for (const fn of this.#listeners) fn();
  }
  /** The tab that the owner sees of this space (rule 43). */
  shown(space: string): OpenTab | null {
    const all = this.tabs.all.filter((o) => o.space === space && this.tabs.line.holds(o.id));
    return all.find((o) => o.id === this.#last.get(space)) ?? all.at(-1) ?? null;
  }
  /** Its run is over and the page is the owner's to go on with (rule 11), so no bot is at work there. */
  isLeft({ runId, pin }: OpenTab): boolean {
    if (runId === null || pin?.why !== 'errand') return false;
    const run = this.#read((r) => findRun(r, runId));
    return run === null || !ACTIVE.includes(run.state);
  }
  /**
   * Pages that were left to the owner give their place to whoever needs one, the oldest first: they must not keep every
   * other task out for a day. While the owner looks at the browser none of them goes.
   */
  #giveWay(isNeeded: () => boolean): void {
    for (const o of this.tabs.all) {
      if (this.#watchers > 0 || !isNeeded()) return;
      if (o.hold !== null || this.#frozen.has(o.space) || !this.isLeft(o)) continue;
      void this.drop(o).catch((e: unknown) => this.#p.failed('browser.close', e));
    }
  }
  /** The owner takes over, or gives back. The tabs of its runs stay for as long as that lasts. */
  freeze(space: string, on: boolean): void {
    if (on) this.#frozen.add(space);
    else this.#frozen.delete(space);
    for (const o of this.tabs.all.filter((x) => x.space === space)) {
      if (on) void o.page?.letGo().catch(() => undefined);
      if (on && o.pin === null) this.tabs.pin(o.id, this.#p.clock.now() + DAY_MS, 'owner');
      if (!on && o.pin?.why === 'owner') this.tabs.unpin(o.id);
    }
  }
  /** While somebody looks nothing is closed for rest. */
  watch(): () => void {
    let isOver = false;
    this.#watchers += 1;
    return () => {
      if (isOver) return;
      isOver = true;
      this.#watchers -= 1;
      this.#giveWay(() => this.tabs.isShort());
      this.tabs.line.pass();
      this.running.used();
    };
  }

  // The contract, by leases.

  #of(l: Pick<TabLease, 'id'>): OpenTab {
    return this.tabs.get(l.id);
  }
  async lease(
    runId: string,
    as: TabAs,
    { space, ...o }: { wait?: boolean; signal?: AbortSignal; space?: string } = {},
  ): Promise<TabLease> {
    const own = this.whoIs(runId).space;
    if (space !== undefined && space !== own)
      throw new XinuError('policy_blocked', 'a run opens tabs in its own space');
    return this.tabs.view(await this.take({ runId, space: own, as }, o));
  }
  async release(id: string): Promise<void> {
    await this.tabs.release(id);
  }
  open(l: TabLease, url: string): Promise<Snapshot> {
    return this.visit(this.#of(l), url);
  }
  snapshot(l: TabLease, o?: { scope?: string; offset?: number }): Promise<Snapshot> {
    return this.look(this.#of(l), o);
  }
  /** For code of ours that has the owner's word for it already. An order, a signature and a password stay refused. */
  act(l: TabLease, id: string, act: BrowserAct): Promise<ActResult> {
    return this.carry(this.#of(l), { id, act, check: notOwnersAlone });
  }
  press(l: TabLease, id: string, act: BrowserAct, o: Press): Promise<ActResult> {
    const { files, to, sends, makesAccount, talks, orders, signal } = o;
    let isLookedAt = false;
    const order: Order = {
      ...{ id, act, ...(files === undefined ? {} : { files }), ...(to === undefined ? {} : { to }) },
      ...(sends === undefined ? {} : { sends }),
      ...(makesAccount === undefined ? {} : { makesAccount }),
      ...(talks === undefined ? {} : { talks }),
      looksItself: true,
      async check(now, page) {
        isLookedAt = true;
        const isOrder = (now.class === 'order' || now.class === 'sign') && orders !== true;
        if (isOrder || (now.class === 'password_change' && makesAccount !== true)) notOwnersAlone(now);
        await o.check({ class: now.class, form: () => page.formNow(id) });
      },
    };
    return this.carry(this.#of(l), order, signal).catch((e: unknown) => {
      // It is looked at before anything is given to it. Somebody who holds the tab does not let it come to that.
      if (isLookedAt || !(e instanceof XinuError)) throw e;
      throw withMore(e, { applied: false });
    });
  }
  screenshot(l: TabLease, at?: RefAt): Promise<BlobRef> {
    return this.shoot(this.#of(l), at);
  }
  download(l: TabLease, at: RefAt): Promise<QuarantinedFile> {
    const act: BrowserAct = { kind: 'click', ref: at.ref };
    return this.fetch(this.#of(l), { id: at.snapshotId, act, check: notOwnersAlone });
  }
  state(space: string): 'active' | 'grace' | 'stopped' {
    return this.running.state(space);
  }
  pin(id: string, until: number, why: PinReason): void {
    if (why === 'errand' || why === 'challenge') this.#giveWay(() => this.tabs.isPinFull(id));
    this.tabs.pin(id, until, why);
  }
  unpin(id: string): void {
    this.tabs.unpin(id);
  }
  /** Reads something of a page by code of ours, for the search pages of the ladder. */
  readBy<T>(o: OpenTab, fn: (page: PageView) => Promise<T>, signal: AbortSignal): Promise<T> {
    return this.#in(o, fn, { signal });
  }
  form(l: TabLease): Promise<FormFacts> {
    return this.#in(this.#of(l), (page) => page.form());
  }
  async letGo(id: string): Promise<void> {
    await this.tabs.get(id).page?.letGo();
  }
  capture(l: TabLease): Promise<BlobRef> {
    const o = this.#of(l);
    return this.#in(o, async (page) => {
      requireNoCode(o, NO_PICTURE);
      const { bytes, mediaType } = await page.print();
      return this.#kept(o, bytes, mediaType);
    });
  }
  async showChallenge(l: Pick<TabLease, 'id'>, o: AskMore & { until: number }): Promise<ChallengeEnd> {
    const tab = this.#of(l);
    const { end } = this.challenges.ask(tab, o);
    await this.#toFront(tab);
    return end.promise;
  }
  /** Resolves when nothing that began before is under way in the tab. */
  async hold(id: string, why: HoldReason): Promise<{ release(): Promise<void> }> {
    const o = this.tabs.get(id);
    if (o.hold !== null) throw new XinuError('lease_limit', 'somebody holds this tab', { reason: o.hold });
    o.hold = why;
    await o.queue;
    const { page } = o;
    // Under the hands of the owner nothing that they send is held back. A page that has ended meanwhile sends nothing.
    if (why !== 'fill' && page !== null) await this.#pages.during(page, page.letGo()).catch(() => undefined);
    return {
      release: async () => {
        await this.tabs.clearAbove(o);
        o.hold = null;
      },
    };
  }
  /** Of a whole space. Said in the rows first: a daemon that ends in the middle asks everybody there to sign in again. */
  async clearProfile(space: string): Promise<void> {
    this.#p.store().tx((t) => {
      const all = t.prepare("SELECT id FROM accounts WHERE space = ? AND kind = 'site'").all([space]);
      for (const { id } of all) this.sites.ended(t, String(id));
    });
    await Promise.all(this.tabs.all.filter((o) => o.space === space).map((o) => this.drop(o)));
    this.sites.forget();
    await this.running.clear(space);
  }
  registerSiteRules(fn: (runId: string, origin: string) => SiteRule | null): void {
    if (this.#rules !== null) throw new XinuError('conflict', 'somebody gives the rules of sites already');
    this.#rules = fn;
  }
  registerPlanned(fn: (runId: string, origin: string, text: string) => boolean): void {
    this.#planned.push(fn);
  }
  async locate(l: TabLease, by: { role: string; name: string; within?: string }): Promise<RefAt[]> {
    return this.#in(this.#of(l), (page) => Promise.resolve(page.locate(by)));
  }
  async text(l: TabLease, at: RefAt): Promise<{ text: string; entry?: string; labels: Labels }> {
    const o = this.#of(l);
    const said = await this.#in(o, async (page) => {
      const entry = page.entry(at);
      return { text: await page.text(at), ...(entry === null ? {} : { entry }) };
    });
    return { ...said, labels: this.labelsOf(o) };
  }
  line(runId: string): { place: number; since: number } | null {
    return this.tabs.line.of(runId);
  }
  holdAccount(account: string, runId: string): Promise<{ release(): Promise<void> }> {
    return this.tabs.line.keepAccount(account, runId);
  }
}
const NOT_THE_WAY = 'it is another site than the one at which this way was proved';
/** What only looks, or moves the page, sends nothing that stands in it. */
const MOVES: ReadonlySet<BrowserAct['kind']> = new Set(['scroll', 'hover']);
/**
 * In a tab for a code of `at`: the page, the part of it that is touched, and where its form or link leads are all of that
 * very origin. Else nothing is typed or pressed there at all.
 */
function requireInside(at: string | null, now: Judged, address: string, { kind }: BrowserAct): void {
  if (at === null || MOVES.has(kind)) return;
  if (isElsewhere(address, at) || leadsOutOf(at, now))
    throw new XinuError(
      'policy_blocked',
      'this would give a code of the owner to another address than that of its own site, so nothing was typed or pressed',
    );
}
interface InTab {
  opens?: boolean;
  /** Only in the page that is there: it is not opened again. */
  stays?: boolean;
  holder?: boolean;
  /** For the owner alone: nothing of the page goes to anybody. */
  asOwner?: boolean;
  signal?: AbortSignal;
}

/** Somebody signs in there, by hand or by code: nobody is signed in yet, and that is no fault. */
const isAtDoor = (o: OpenTab): boolean => o.hold === 'owner_sign_in' || o.hold === 'fill';

const gone = (): never => {
  throw new XinuError('conflict', 'the page to sign in at is gone', { reason: 'challenge_lost' });
};

function notOwnersAlone(now: Judged): void {
  if (['order', 'sign', 'password_change'].includes(now.class))
    throw new XinuError('policy_blocked', `the owner does this by hand: ${now.reason}`);
}

/** A page of ours without the network, read as every other page is (rule 42). */
async function tryOut(chrome: Chrome): Promise<boolean> {
  const page = await chrome.profile.newPage();
  try {
    await page.setContent('<title>Check</title><button>Ready</button>');
    const outline = await page.ariaSnapshot({ mode: 'ai' });
    return /button "Ready" \[ref=e\d+\]/.test(outline) && (await page.title()) === 'Check';
  } finally {
    await page.close().catch(() => undefined);
  }
}
