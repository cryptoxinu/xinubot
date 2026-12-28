import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pause, withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Chrome, ChromeStart } from './chrome/chrome.ts';
import { type ProfileFolder, occupied } from './chrome/folder.ts';
import type { BrowserSystem } from './chrome/system.ts';

const GB = 1024 ** 3;
/** 07, section 11: measured by spike E3 with the advertising hosts blocked. */
export const MEMORY_LIMIT = 1.2 * GB;
const REST_MS = 2 * 60_000;
/** A browser that never rests is started anew when it holds so much without a tab, or after so long (R-062). */
const EMPTY_LIMIT = 0.5 * GB;
/** The processes of the last pages end after them. What Chrome holds without a tab is known only then. */
const EBB_MS = 10_000;
const OLD_MS = 12 * 3_600_000;
const WATCH_MS = 30_000;
const HOUR = 3_600_000;
const MOST_STOPS = 3;
/** The check of a version that was not started before (rule 42). */
const CHECK_MS = [5000, 30_000] as const;
const CALM_MS = 60_000;
const UPDATE_MS = 15 * 60_000;
/** So long does whoever needs a Chrome wait, with the check of a new version and the end of one that was there before. */
export const MOST_WAIT_MS = 4 * 60_000;
/** A start that was told to end and has not so long after that is looked into, and again after the same time. */
export const STUCK_MS = 2 * 60_000;
/** So long has the watch to see that a start is over. */
export const LEFT_MS = 25_000;
/** So long does whoever closes it wait for one that is only starting. */
const END_MS = 30_000;
/** Of the turn that the end of the daemon gives: the part in which Chrome closes by itself, and that in which its end is seen. */
const POLITE = 0.5;
const SEEN = 0.85;

export interface RunningParts {
  clock: Clock;
  system: BrowserSystem;
  /** The place of Chrome on this Mac, or null. */
  app(): string | null;
  start(o: ChromeStart): Promise<Chrome>;
  /** Uses a page of it, and says whether it answered as it should. */
  tryOut(c: Chrome): Promise<boolean>;
  /** `profiles` of the data folder. */
  profiles: string;
  downloads: string;
  refuses(host: string): boolean;
  /** Whether there is still somebody whose profile this is. */
  mayOpen?(key: string): boolean;
  /** Which build of ours has tried which Chrome. */
  build: string;
  /** A tab has a place, a pin stands or the owner looks. */
  inUse(): boolean;
  isCalm(): boolean;
  /** Every tab is gone, and nobody asked for it. */
  lost(why: 'crash' | 'memory'): void;
  tell(state: 'ok' | 'degraded' | 'critical', text: string): void;
}
interface Starting {
  key: string;
  work: Promise<Chrome>;
  /** Tells it to end. */
  stop: AbortController;
  /** Nothing waits for it any more, and it may touch nothing that others use. */
  letGo: AbortController;
  /** Where it begins its Chromes: one for each check of the version, and its own. */
  folders: Set<ProfileFolder>;
  /** Resolves when another one may start. */
  over: PromiseWithResolvers<void>;
}
interface Off {
  say: string;
  /** A start that does not end. It is over with that start. */
  isStuck?: true;
  /** A version of which we know that it answers wrongly, tried again when it or our build changes. */
  version?: string;
  /** Tried again by itself: when the Mac is calm, or at this time. */
  calm?: true;
  until?: number;
}

/** The one Chrome that may be open: when it starts, when it ends, and why there is none now (rules 1, 12, 13 and 42). */
export class Running {
  readonly #p: RunningParts;
  readonly #purging = new Set<string>();
  #now: { key: string; chrome: Chrome } | null = null;
  /** One that is no longer used and was not seen to end. No other one starts before that. */
  #leaving: Chrome | null = null;
  /**
   * One that is starting. `stop` ends it: whoever closes the browser means that one too. It stands here until nothing of
   * it is at work any more, also when nobody waits for it: until then no other Chrome starts, and no profile is cleared.
   */
  #starting: Starting | null = null;
  /** Where a Chrome was begun, until it was seen to be over. */
  readonly #begun = new Set<ProfileFolder>();
  #stuck: { cancel(): void } | null = null;
  /** The look at what such a one has left. It is void as soon as that start ends or goes on. */
  #clearing: object | null = null;
  #off: Off | null = null;
  #rest: { cancel(): void } | null = null;
  #watch: { cancel(): void } | null = null;
  #ebb: { cancel(): void } | null = null;
  #calm: { cancel(): void } | null = null;
  #stops: number[] = [];
  /** The version that this process has tried out. */
  #tried: string | null = null;
  #isStopped = false;

  constructor(p: RunningParts) {
    this.#p = p;
  }

  /** The profile that is open: a space, or `space/account`. */
  get key(): string | null {
    return this.#now?.key ?? null;
  }
  /** The version that answered as it should. */
  get version(): string | null {
    return this.#tried;
  }
  get chrome(): Chrome | null {
    return this.#now?.chrome ?? null;
  }
  state(space: string): 'active' | 'grace' | 'stopped' {
    if (this.#now?.key.split('/')[0] !== space) return 'stopped';
    return this.#p.inUse() ? 'active' : 'grace';
  }
  /** Why no page can be opened at this moment. Rungs 5 and 6 are not offered then. */
  get why(): string | null {
    if (this.#off === null) return this.#p.app() === null ? NO_CHROME : null;
    const { until, calm } = this.#off;
    if (until !== undefined && until <= this.#p.clock.now()) return null;
    return calm === true && this.#p.isCalm() ? null : this.#off.say;
  }

  /** The same, after a look at the version: Chrome updates itself, and the new one may be good again. */
  async whyNow(): Promise<string | null> {
    const off = this.#off;
    const app = this.#p.app();
    if (off?.version !== undefined && app !== null) {
      const now = await this.#p.system.version(app).catch(() => '');
      if (now !== '' && now !== off.version && this.#off === off) this.#off = null;
    }
    return this.why;
  }

  /**
   * The Chrome of this profile, started if need be. Another one that is open is closed before. After its time it fails for
   * whoever asked, and what it had started is told to end. `isWanted`: asked after each wait, so that none starts for a
   * tab that was closed meanwhile, as by a pause.
   */
  async need(key: string, isWanted = (): boolean => true): Promise<Chrome> {
    this.#rest?.cancel();
    const { clock } = this.#p;
    const end = clock.elapsed() + MOST_WAIT_MS;
    const late = (): XinuError => new XinuError('tool_failed', 'the browser did not start in time');
    const inTime = <T>(work: Promise<T>, why = late): Promise<T> =>
      withDeadline(clock, Math.max(0, end - clock.elapsed()), work, why);
    for (;;) {
      if ([...this.#purging].some((k) => isWithin(key, k))) throw occupied();
      if (this.#p.mayOpen?.(key) === false) throw new XinuError('not_found', 'this account is gone');
      if (!isWanted()) throw new XinuError('tool_failed', 'the browser was closed');
      if (this.#now?.key === key) return this.#now.chrome;
      const other = this.#starting;
      if (other === null) break;
      if (this.#off?.isStuck === true) throw new XinuError('tool_failed', this.#off.say);
      if (other.key === key && !other.stop.signal.aborted) return inTime(other.work);
      await inTime(other.over.promise);
    }
    const [stop, letGo] = [new AbortController(), new AbortController()];
    const over = Promise.withResolvers<void>();
    const how = { key, stop, letGo, over, folders: new Set<ProfileFolder>() };
    // Whoever waits for one that is let go waits no longer.
    const isLetGo = new Promise<never>((_, no) => {
      letGo.signal.addEventListener('abort', () => no(late()), { once: true });
    });
    const opened = this.#open(how).then(
      (c) => {
        this.#ended(how);
        return c;
      },
      (e: unknown) => {
        this.#failed(how);
        throw e;
      },
    );
    const work = Promise.race([opened, isLetGo]);
    this.#starting = { ...how, work };
    stop.signal.addEventListener('abort', () => this.#told(how), { once: true });
    return inTime(work, () => {
      const why = late();
      stop.abort(why);
      return why;
    });
  }

  /** Nobody waits for it any more. It is over when that was seen, and not before. */
  #failed(it: Omit<Starting, 'work'>): void {
    if (this.#starting?.over !== it.over) return;
    if (isClear(it)) return this.#ended(it);
    it.stop.abort(new Late());
    void this.#lookAtStuck();
  }
  /** It is over, or it is let go: another one may start, and what was said of it counts no more. */
  #ended({ over }: Pick<Starting, 'over'>): void {
    if (this.#starting?.over !== over) return;
    this.#inTimeAgain({ over });
    this.#starting = null;
    over.resolve();
    this.used();
  }
  /** It was told to end, by whoever closes it or because its time is over. The first word counts. */
  #told(it: Pick<Starting, 'over'>): void {
    if (this.#starting?.over === it.over && this.#stuck === null) this.#lookLater();
  }
  /** One Chrome that was told to end did so, and the start goes on with another. */
  #inTimeAgain(it: Pick<Starting, 'over'>): void {
    if (this.#starting?.over !== it.over) return;
    this.#stuck?.cancel();
    [this.#stuck, this.#clearing] = [null, null];
    if (this.#off?.isStuck !== true) return;
    this.#off = null;
    this.#p.tell('ok', '');
  }
  #lookLater(): void {
    this.#stuck?.cancel();
    this.#stuck = this.#p.clock.setTimer(STUCK_MS, () => void this.#lookAtStuck());
  }
  /**
   * A start that was told to end and does not, or of which nobody has seen the end. When all that it began is seen to be
   * over, the browser works again. Else it stays off, for only one Chrome may run, and the owner reads what they can do.
   */
  async #lookAtStuck(): Promise<void> {
    const it = this.#starting;
    if (it === null) return;
    this.#stuck?.cancel();
    this.#stuck = null;
    const mine = (this.#clearing = {});
    // Each ends only what is its own, so what comes of it later does no harm to anybody.
    const all = Promise.all([...it.folders].map((f) => f.clear()));
    const isOver = await withDeadline(this.#p.clock, LEFT_MS, all, () => new Late()).then(
      () => isClear(it),
      () => false,
    );
    // It can have ended by itself meanwhile, and the next one is at work.
    if (this.#clearing !== mine) return;
    this.#clearing = null;
    if (isOver) {
      const why = new Late();
      it.stop.abort(why);
      for (const f of it.folders) f.release();
      it.letGo.abort(why);
      return this.#ended(it);
    }
    if (this.#off?.isStuck !== true) this.#switchOff({ say: STUCK, isStuck: true }, 'critical');
    if (!this.#isStopped) this.#lookLater();
  }

  async #open(it: Omit<Starting, 'work'>): Promise<Chrome> {
    const { key, stop } = it;
    const { signal } = stop;
    await this.#closeOpen().catch((e: unknown) => {
      // Asked again at the next use, whatever this says.
      this.#switchOff({ say: LEAVING, until: this.#p.clock.now() + CALM_MS }, 'degraded');
      throw e;
    });
    if (this.#off?.say === LEAVING) this.#off = null;
    signal.throwIfAborted();
    let chrome: Chrome;
    try {
      const app = await this.#checked(it);
      chrome = await this.#start(app, join(this.#p.profiles, key), it, signal);
    } catch (e) {
      if (isOccupied(e)) this.#switchOff({ say: BESIDE, until: this.#p.clock.now() + CALM_MS }, 'degraded');
      throw e;
    }
    if (signal.aborted) await chrome.close();
    signal.throwIfAborted();
    this.#now = { key, chrome };
    this.#off = null;
    this.#p.tell('ok', '');
    this.#watch = this.#p.clock.setTimer(WATCH_MS, () => void this.#look());
    return chrome;
  }

  #start(app: string, profile: string, it: Omit<Starting, 'work'>, signal: AbortSignal): Promise<Chrome> {
    const { clock, downloads } = this.#p;
    let mine: Chrome | null = null;
    const begun = this.#p.start({
      ...{ app, profile, downloads, signal, refuses: (h: string) => this.#p.refuses(h) },
      onStop: () => this.#told(it),
      onFolder: (folder) => {
        it.folders.add(folder);
        for (const f of this.#begun) if (f.isClear) this.#begun.delete(f);
        this.#begun.add(folder);
      },
      onFault: (what) => this.#switchOff({ say: `${what}.`, until: clock.now() + HOUR }, 'critical'),
      onGone: () => {
        if (mine === null || this.#now?.chrome !== mine) return;
        this.#gone();
        this.#p.lost('crash');
      },
    });
    return begun.then((c) => {
      // Whatever is done with it while it is not open yet ends with it.
      signal.addEventListener('abort', () => void c.close({ atOnce: true }), { once: true });
      return (mine = c);
    });
  }

  /** The app is there, is the vendor's, can be changed by nobody else, and this version of it answers as it should. */
  async #checked(it: Omit<Starting, 'work'>): Promise<string> {
    if (this.#isStopped) throw new XinuError('tool_failed', 'the browser is off');
    const app = this.#p.app();
    if (app === null) throw new XinuError('unsupported', NO_CHROME, { notYet: 'chrome' });
    const { system } = this.#p;
    const { signal } = it.stop;
    const version = await system.version(app);
    signal.throwIfAborted();
    const isOther = this.#off?.version !== undefined && this.#off.version !== version;
    if (isOther) this.#off = null;
    const { why } = this;
    if (why !== null) throw new XinuError('tool_failed', why);
    const isGood = (await system.isSafe(app)) && (await system.isGenuine(app));
    signal.throwIfAborted();
    if (!isGood) {
      const say =
        'This is not the Chrome that Google signed, or others can change it. The browser stays off.';
      // Looked at again later: while Chrome updates itself its signature does not hold for a moment.
      this.#switchOff({ say, version, until: this.#p.clock.now() + HOUR }, 'critical');
      throw new XinuError('tool_failed', say);
    }
    if (this.#tried !== version) await this.#try(app, version, it);
    return app;
  }

  /**
   * On a folder of its own, before anybody gets a tab. Broken is only what answered and answered wrongly. One that was
   * too slow, or did not start because the disk was full or the Mac did not say something, is tried again.
   */
  async #try(app: string, version: string, it: Omit<Starting, 'work'>): Promise<void> {
    const [{ signal }, { signal: letGo }] = [it.stop, it.letGo];
    const { clock, profiles, build } = this.#p;
    const marks = join(profiles, '.known-broken');
    if ((await readFile(marks, 'utf8').catch(() => '')) === `${build} ${version}`)
      return this.#broken(version);
    let how = '';
    for (const [n, ms] of CHECK_MS.entries()) {
      const profile = join(profiles, `.check-${n}`);
      const over = new AbortController();
      const either = AbortSignal.any([signal, over.signal]);
      const begun = this.#start(app, profile, it, either);
      const work = begun.then((c) => this.#p.tryOut(c));
      const verdict = await withDeadline(clock, ms, work, () => new Late()).catch((e: unknown) => {
        if (isOccupied(e)) throw e;
        return e instanceof Late ? 'late' : 'failed';
      });
      // One that is too slow is ended here, for only one Chrome may run (rule 1). Nobody waits for its answer any more.
      if (verdict === 'late') over.abort(new Late());
      await begun.then(
        (c) => c.close(),
        (e: unknown) => {
          if (isOccupied(e)) throw e;
        },
      );
      // The next start may be at work on the same folder.
      letGo.throwIfAborted();
      // One of which nobody saw the end: no other one begins beside it.
      if (!isClear(it)) throw new XinuError('tool_failed', 'the browser that was tried out does not end');
      // This one has ended after all. The time of the next one is its own.
      if (!signal.aborted) this.#inTimeAgain(it);
      if (!(await this.#available(profile))) throw occupied();
      letGo.throwIfAborted();
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      signal.throwIfAborted();
      if (verdict === true) {
        this.#tried = version;
        return;
      }
      if (verdict === false) {
        await mkdir(profiles, { recursive: true, mode: 0o700 });
        await writeFile(`${marks}.new`, `${build} ${version}`, { mode: 0o600 });
        await rename(`${marks}.new`, marks);
        return this.#broken(version);
      }
      how = verdict === 'late' ? 'was too slow to start' : 'could not be started';
    }
    const say = `Chrome ${version} ${how}. I try again when the computer is calmer.`;
    this.#switchOff({ say, calm: true }, 'degraded');
    this.#waitForCalm();
    throw new XinuError('tool_failed', say);
  }
  #broken(version: string): never {
    const say = `Chrome updated to ${version}. The browser waits for an update of Xinu Host.`;
    this.#switchOff({ say, version }, 'degraded');
    this.#waitForUpdate();
    throw new XinuError('tool_failed', say);
  }
  /** So that a good one is found also when nobody asks for a tab: what is told to the owner ends then too. */
  #waitForUpdate(): void {
    this.#calm?.cancel();
    this.#calm = this.#p.clock.setTimer(UPDATE_MS, () => {
      if (this.#off?.version === undefined) return;
      void this.whyNow().then((why) => (why === null ? this.#p.tell('ok', '') : this.#waitForUpdate()));
    });
  }
  /** Says that all is well again without an act of the owner; the next use then tries. */
  #waitForCalm(): void {
    this.#calm?.cancel();
    this.#calm = this.#p.clock.setTimer(CALM_MS, () => {
      if (this.#off?.calm !== true) return;
      if (!this.#p.isCalm()) return this.#waitForCalm();
      this.#off = null;
      this.#p.tell('ok', '');
    });
  }
  #switchOff(off: Off, how: 'degraded' | 'critical'): void {
    this.#off = off;
    this.#p.tell(how, off.say);
  }

  /** Somebody used it just now. */
  used(): void {
    this.#rest?.cancel();
    this.#rest = null;
    if (this.#now === null || this.#p.inUse()) return;
    this.#rest = this.#p.clock.setTimer(REST_MS, () => {
      if (!this.#p.inUse()) void this.close().catch(() => undefined);
      else this.used();
    });
  }
  /** The last tab is closed. One that is old or has grown does not wait for its two minutes. */
  async emptied(): Promise<void> {
    this.used();
    const { chrome } = this;
    if (chrome === null || this.#p.inUse()) return;
    if (this.#p.clock.elapsed() - chrome.startedAt >= OLD_MS) return this.close();
    this.#ebb?.cancel();
    this.#ebb = this.#p.clock.setTimer(EBB_MS, () => void this.#shrink(chrome).catch(() => undefined));
  }
  /** A sign-in can last only as long as this Chrome, so it is not closed for what a page that is ending still holds. */
  async #shrink(chrome: Chrome): Promise<void> {
    const isFree = (): boolean => this.chrome === chrome && !this.#p.inUse();
    if (isFree() && (await chrome.memory().catch(() => 0)) > EMPTY_LIMIT && isFree()) await this.close();
  }

  async #look(): Promise<void> {
    const { chrome } = this;
    if (chrome === null) return;
    const bytes = await chrome.memory().catch(() => 0);
    if (this.chrome !== chrome) return;
    if (bytes <= MEMORY_LIMIT) {
      this.#watch = this.#p.clock.setTimer(WATCH_MS, () => void this.#look());
      return;
    }
    this.#gone();
    const now = this.#p.clock.now();
    this.#stops = [...this.#stops.filter((at) => now - at < HOUR), now];
    const [first = now] = this.#stops;
    if (this.#stops.length >= MOST_STOPS) {
      const say = 'The browser took too much memory three times in an hour, so it stays off for a while.';
      this.#switchOff({ say, until: first + HOUR }, 'critical');
    }
    this.#p.lost('memory');
    // Whether it did end is asked again before the next one starts.
    await chrome.close({ atOnce: true }).catch(() => undefined);
  }

  #gone(): void {
    if (this.#now !== null) this.#leaving = this.#now.chrome;
    this.#now = null;
    this.#rest?.cancel();
    this.#watch?.cancel();
    this.#ebb?.cancel();
    [this.#rest, this.#watch, this.#ebb] = [null, null, null];
  }
  /** Closes it, also one that is only starting, and waits until nothing of it is left. Its profile stays. */
  async close(o: { atOnce?: true } = {}): Promise<void> {
    const under = this.#starting;
    under?.stop.abort(
      new XinuError('tool_failed', this.#isStopped ? 'the browser is off' : 'the browser was closed'),
    );
    await this.#closeOpen(o);
    if (under === null) return;
    const still = (): XinuError => new XinuError('conflict', 'the browser that was starting does not end');
    await withDeadline(this.#p.clock, END_MS, under.over.promise, still);
  }
  async #closeOpen(o: { atOnce?: true } = {}): Promise<void> {
    this.#gone();
    const last = this.#leaving;
    await last?.close(o);
    if (this.#leaving === last) this.#leaving = null;
  }

  /**
   * Forgets who is signed in there: in a whole space, in whose folder those of its accounts lie, or in one account
   * (`space/account`), and then no other one is touched. `shared`: only what the accounts of a space do not have for themselves.
   */
  async clear(key: string, { shared = false }: { shared?: boolean } = {}): Promise<void> {
    if ([...this.#purging].some((k) => isWithin(k, key) || isWithin(key, k))) throw occupied();
    this.#purging.add(key);
    try {
      // One that was not seen to end can be on any of them.
      const isInUse = [this.key, this.#starting?.key].some((k) => k != null && isWithin(k, key));
      if (isInUse || this.#leaving !== null) await this.close();
      const profile = join(this.#p.profiles, key);
      if (!(await this.#available(profile, 'tree'))) throw occupied();
      const parts = shared ? (await readdir(profile)).filter((name) => !name.startsWith('acc_')) : [''];
      for (const part of parts)
        await rm(join(profile, part), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } finally {
      this.#purging.delete(key);
    }
  }
  async #available(profile: string, scope: 'profile' | 'tree' = 'profile'): Promise<boolean> {
    const { clock, system } = this.#p;
    const ps = await withDeadline(
      clock,
      LEFT_MS,
      system.processesOf(profile, undefined, undefined, scope),
      () => new XinuError('tool_failed', 'the Mac does not say which processes there are'),
    );
    return ps.length === 0;
  }

  /** What the tries of a daemon that ended in the middle have left. */
  async tidy(): Promise<void> {
    const { profiles } = this.#p;
    for (const name of await readdir(profiles).catch(() => []))
      if (name.startsWith('.check-')) {
        const profile = join(profiles, name);
        if (await this.#available(profile).catch(() => false))
          await rm(profile, { recursive: true, force: true });
      }
  }

  /**
   * The end of the daemon, by `deadline`. Chrome has a fixed part of the time to close by itself. Then its group is ended
   * with one signal, whatever a page, the library or the list of processes is doing, and only that is waited for.
   */
  async stop(deadline: number): Promise<void> {
    this.#isStopped = true;
    this.#calm?.cancel();
    const { clock } = this.#p;
    const began = clock.elapsed();
    const turn = Math.max(0, deadline - clock.now());
    const left = (part: number): number => Math.max(0, turn * part - (clock.elapsed() - began));
    const [polite, over] = [new AbortController(), new AbortController()];
    const closed = this.close().catch(() => undefined);
    void closed.then(() => polite.abort());
    try {
      await pause(clock, left(POLITE), polite.signal);
      const ends = [...this.#begun].map((f) => f.endGroup(over.signal));
      const late = (): XinuError => new XinuError('timeout', 'the browser did not finish closing');
      await withDeadline(clock, left(SEEN), Promise.all([...ends, closed]), late);
    } finally {
      over.abort();
      this.#stuck?.cancel();
    }
  }
}

const isWithin = (key: string, folder: string): boolean => key === folder || key.startsWith(`${folder}/`);
const isOccupied = (e: unknown): boolean => e instanceof XinuError && e.details?.['reason'] === 'beside';
class Late extends Error {}
/** Nothing that it began can still be there, or come. */
const isClear = ({ folders }: Pick<Starting, 'folders'>): boolean => [...folders].every((f) => f.isClear);
/** For the owner, on the page of health, and for the bot that wanted a page. */
export const STUCK =
  'The browser was starting and does not come to its end, so it stays off. Restart Xinu Bot. If the folder is still in use, quit that Chrome or restart the Mac.';
/** The same for one that was open. */
export const LEAVING =
  'The browser that was open does not come to its end, so no other one starts. I try again by myself. If this stays, restart Xinu Bot.';
/** The same where a program has the folder that nobody can show to be ours. It is not ended for that. */
export const BESIDE =
  'Another program is at work in the folder of the browser, so it stays off. Quit that program or restart the Mac. I try again by myself.';
export const NO_CHROME = 'Google Chrome is not on this Mac. Install it, and the browser works.';

/** In the owner's own folder of apps, or in that of the Mac. */
export function chromeIn(homes: readonly string[], exists: (path: string) => boolean): string | null {
  return homes.map((h) => join(h, 'Google Chrome.app')).find((p) => exists(p)) ?? null;
}
