import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pause, withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Chrome, ChromeStart } from './chrome/chrome.ts';
import type { BrowserSystem, Proc } from './chrome/system.ts';

const GB = 1024 ** 3;
/** 07, section 11: measured by spike E3 with the advertising hosts blocked. */
export const MEMORY_LIMIT = 1.2 * GB;
const REST_MS = 2 * 60_000;
/** A browser that never rests is started anew when it holds so much without a tab, or after so long (R-062). */
const EMPTY_LIMIT = 0.5 * GB;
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
/** So long the Mac has to say which processes there are, and to end them. What comes later ends nothing. */
export const LEFT_MS = 25_000;
const LEFT_AGAIN_MS = 500;
/** So long does whoever closes it wait for one that is only starting. */
const END_MS = 30_000;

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
  /** The folders on which it has begun a Chrome. */
  launches: Map<string, Launch>;
  /** Those that it is known to have begun, each by its number and its start. */
  own: Set<string>;
  /** Resolves when another one may start. */
  over: PromiseWithResolvers<void>;
}
interface Launch {
  /** In seconds, as the Mac gives the start of a process. */
  since: number;
  /** The library does not know yet how it went, so a process can still come. */
  isPending: boolean;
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
  #now: { key: string; chrome: Chrome } | null = null;
  /**
   * One that is starting. `stop` ends it: whoever closes the browser means that one too. It stands here until nothing of
   * it is at work any more, also when nobody waits for it: until then no other Chrome starts, and no profile is cleared.
   */
  #starting: Starting | null = null;
  #stuck: { cancel(): void } | null = null;
  /** The look at what such a one has left. It is void as soon as that start ends or goes on. */
  #clearing: object | null = null;
  #off: Off | null = null;
  #rest: { cancel(): void } | null = null;
  #watch: { cancel(): void } | null = null;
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
   * whoever asked, and what it had started is told to end.
   */
  async need(key: string): Promise<Chrome> {
    this.#rest?.cancel();
    const { clock } = this.#p;
    const end = clock.elapsed() + MOST_WAIT_MS;
    const late = (): XinuError => new XinuError('tool_failed', 'the browser did not start in time');
    const inTime = <T>(work: Promise<T>, why = late): Promise<T> =>
      withDeadline(clock, Math.max(0, end - clock.elapsed()), work, why);
    for (;;) {
      if (this.#now?.key === key) return this.#now.chrome;
      const other = this.#starting;
      if (other === null) break;
      if (other.key === key && !other.stop.signal.aborted) return inTime(other.work);
      await inTime(other.over.promise);
    }
    const [stop, letGo] = [new AbortController(), new AbortController()];
    const over = Promise.withResolvers<void>();
    const how = { key, stop, letGo, over, launches: new Map<string, Launch>(), own: new Set<string>() };
    // Whoever waits for one that is let go waits no longer.
    const isLetGo = new Promise<never>((_, no) => {
      letGo.signal.addEventListener('abort', () => no(late()), { once: true });
    });
    const opened = this.#open(how).finally(() => {
      this.#ended(how);
    });
    const work = Promise.race([opened, isLetGo]);
    this.#starting = { ...how, work };
    stop.signal.addEventListener('abort', () => this.#told(how), { once: true });
    return inTime(work, () => {
      const why = late();
      stop.abort(why);
      return why;
    });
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
   * A start that was told to end and does not. When all that is left of it are processes that it began itself, they are ended
   * by their own numbers, and the browser works again. Else it stays off, for a second Chrome beside it could be ended with
   * it, and the owner reads what they can do.
   */
  async #lookAtStuck(): Promise<void> {
    const it = this.#starting;
    if (it === null) return;
    const { clock } = this.#p;
    const end = clock.elapsed() + LEFT_MS;
    const mine = (this.#clearing = {});
    // Asked after each wait and right before each signal: it can end by itself meanwhile, and the next one begins then.
    const may = (): boolean => this.#clearing === mine && clock.elapsed() < end;
    const left = await withDeadline(clock, LEFT_MS, this.#clearLeft(it, may), () => new Late()).catch(
      () => 'unknown' as const,
    );
    if (this.#clearing !== mine) return;
    this.#clearing = null;
    if (left === 'none') {
      const why = new Late();
      it.stop.abort(why);
      it.letGo.abort(why);
      return this.#ended(it);
    }
    const say = left === 'other' ? STUCK_BESIDE : STUCK;
    if (this.#off?.say !== say) this.#switchOff({ say, isStuck: true }, 'critical');
    if (!this.#isStopped) this.#lookLater();
  }
  /**
   * What is left of it on its folders, after its own processes were ended. `other`: one of which nobody can show that this
   * start began it, however young it is, and then none is ended.
   */
  async #clearLeft({ launches, own }: Starting, may: () => boolean): Promise<'none' | 'other' | 'unknown'> {
    const { system, clock } = this.#p;
    // It has begun nothing yet, so what it waits for is the end of the one before it.
    if (launches.size === 0) return 'unknown';
    for (const [folder, { since, isPending }] of launches) {
      for (let isSeen = false; ; await pause(clock, LEFT_AGAIN_MS)) {
        const left = await system.processesOf(folder);
        if (!may()) return 'unknown';
        if (left.length === 0) {
          // The library is still at it, and its Chrome could come when another one has the folder.
          if (isPending && !isSeen) return 'unknown';
          break;
        }
        noteOwn(left, since, own);
        if (!left.every((p) => own.has(nameOf(p)))) return 'other';
        isSeen = true;
        await system.end(left, 'SIGKILL', may);
        if (!may()) return 'unknown';
      }
    }
    return 'none';
  }

  async #open(it: Omit<Starting, 'work'>): Promise<Chrome> {
    const { key, stop } = it;
    const { signal } = stop;
    await this.#closeOpen();
    signal.throwIfAborted();
    const app = await this.#checked(it);
    const chrome = await this.#start(app, join(this.#p.profiles, key), it, signal);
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
    const letGo = it.letGo.signal;
    let mine: Chrome | null = null;
    const begun = this.#p.start({
      ...{ app, profile, downloads, signal, letGo, refuses: (h: string) => this.#p.refuses(h) },
      onStop: () => this.#told(it),
      onLaunch: (launch) => {
        const since = it.launches.get(profile)?.since ?? Math.floor(clock.now() / 1000) - 1;
        const one: Launch = { since, isPending: true };
        it.launches.set(profile, one);
        const done = (): void => void (one.isPending = false);
        launch.then(done, done);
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
    const version = await system.version(app);
    const isOther = this.#off?.version !== undefined && this.#off.version !== version;
    if (isOther) this.#off = null;
    const { why } = this;
    if (why !== null) throw new XinuError('tool_failed', why);
    if (!(await system.isSafe(app)) || !(await system.isGenuine(app))) {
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
      const verdict = await withDeadline(clock, ms, work, () => new Late()).catch((e: unknown) =>
        e instanceof Late ? 'late' : 'failed',
      );
      // One that is too slow is ended here, for only one Chrome may run (rule 1). Nobody waits for its answer any more.
      if (verdict === 'late') over.abort(new Late());
      await begun.then(
        (c) => c.close(),
        () => undefined,
      );
      // The next start may be at work on the same folder.
      letGo.throwIfAborted();
      // This one has ended after all. The time of the next one is its own.
      if (!signal.aborted) this.#inTimeAgain(it);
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
      if (!this.#p.inUse()) void this.close();
      else this.used();
    });
  }
  /** The last tab is closed. One that is old or has grown does not wait for its two minutes. */
  async emptied(): Promise<void> {
    this.used();
    const { chrome } = this;
    if (chrome === null || this.#p.inUse()) return;
    const isOld = this.#p.clock.elapsed() - chrome.startedAt >= OLD_MS;
    const isLarge = !isOld && (await chrome.memory().catch(() => 0)) > EMPTY_LIMIT;
    if ((isOld || isLarge) && this.chrome === chrome && !this.#p.inUse()) await this.close();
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
    await chrome.close({ atOnce: true });
  }

  #gone(): void {
    this.#now = null;
    this.#rest?.cancel();
    this.#watch?.cancel();
    [this.#rest, this.#watch] = [null, null];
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
    const { chrome } = this;
    this.#gone();
    await chrome?.close(o);
  }

  /** Forgets who is signed in there, for the purge of a space. Its accounts' folders lie in the same one. */
  async clear(space: string): Promise<void> {
    if ([this.key, this.#starting?.key].some((k) => k?.split('/')[0] === space)) await this.close();
    await rm(join(this.#p.profiles, space), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  /** What the tries of a daemon that ended in the middle have left. */
  async tidy(): Promise<void> {
    const { profiles } = this.#p;
    for (const name of await readdir(profiles).catch(() => []))
      if (name.startsWith('.check-')) await rm(join(profiles, name), { recursive: true, force: true });
  }

  async stop(): Promise<void> {
    this.#isStopped = true;
    this.#calm?.cancel();
    await this.close().finally(() => this.#stuck?.cancel());
  }
}

class Late extends Error {}
const nameOf = (p: Proc): string => `${p.pid} ${p.startedAt}`;
/**
 * Adds those that a start began: a child of this very program that began since, on a folder that only it has, and whatever
 * hangs below it. That a process is young, or names the folder, says nothing of who began it.
 */
function noteOwn(ps: readonly Proc[], since: number, own: Set<string>): void {
  for (const p of ps) if (p.ppid === process.pid && p.startedAt >= since) own.add(nameOf(p));
  for (let before = -1; before !== own.size;) {
    before = own.size;
    const pids = new Set(ps.filter((p) => own.has(nameOf(p))).map((p) => p.pid));
    for (const p of ps) if (pids.has(p.ppid)) own.add(nameOf(p));
  }
}
/** For the owner, on the page of health, and for the bot that wanted a page. */
export const STUCK =
  'The browser was starting and does not come to its end, so it stays off. Restart Xinu Bot, and it works again.';
/** The same where a process is there that nobody can show to be ours. A restart alone would not end that one. */
export const STUCK_BESIDE =
  'The browser does not come to its end, and another program is at work in its folder, so it stays off. Quit that program or restart the Mac, and then restart Xinu Bot.';
export const NO_CHROME = 'Google Chrome is not on this Mac. Install it, and the browser works.';

/** In the owner's own folder of apps, or in that of the Mac. */
export function chromeIn(homes: readonly string[], exists: (path: string) => boolean): string | null {
  return homes.map((h) => join(h, 'Google Chrome.app')).find((p) => exists(p)) ?? null;
}
