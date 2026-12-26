import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Chrome, ChromeStart } from './chrome/chrome.ts';
import type { BrowserSystem } from './chrome/system.ts';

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
/** So long the Mac has to say which processes there are, and to end them. */
const LEFT_MS = 25_000;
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
  /** The folders on which it has begun a Chrome, and when the first began. */
  folders: Set<string>;
  at: number;
  /** Resolves when another one may start. */
  over: PromiseWithResolvers<void>;
}
interface Off {
  say: string;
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
    const how = { key, stop, letGo, over, folders: new Set<string>(), at: clock.now() };
    const work = this.#open(how).finally(() => {
      this.#ended(how);
    });
    this.#starting = { ...how, work };
    stop.signal.addEventListener('abort', () => this.#lookLater(), { once: true });
    return inTime(work, () => {
      const why = late();
      stop.abort(why);
      return why;
    });
  }

  /** It is over, or it is let go: another one may start, and what was said of it counts no more. */
  #ended({ over }: Pick<Starting, 'over'>): void {
    if (this.#starting?.over !== over) return;
    this.#starting = null;
    this.#stuck?.cancel();
    this.#stuck = null;
    over.resolve();
    if (this.#off?.say === STUCK) {
      this.#off = null;
      this.#p.tell('ok', '');
    }
    this.used();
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
    if (it?.stop.signal.aborted !== true) return;
    const isClear = await withDeadline(this.#p.clock, LEFT_MS, this.#clearLeft(it), () => new Late()).catch(
      () => false,
    );
    if (this.#starting !== it) return;
    if (isClear) {
      it.letGo.abort(new Late());
      return this.#ended(it);
    }
    if (this.#off?.say !== STUCK) this.#switchOff({ say: STUCK }, 'critical');
    if (!this.#isStopped) this.#lookLater();
  }
  /** Whether nothing of it is left on its folders. Nobody else's process is ended for that. */
  async #clearLeft({ folders, at }: Starting): Promise<boolean> {
    const { system } = this.#p;
    // It has begun nothing yet, so what it waits for is the end of the one before it.
    if (folders.size === 0) return false;
    // The Mac gives the time of a process in whole seconds.
    const since = Math.floor(at / 1000) - 1;
    for (const folder of folders) {
      const left = await system.processesOf(folder);
      if (left.some((p) => p.startedAt < since)) return false;
      if (left.length === 0) continue;
      await system.end(left, 'SIGKILL');
      if ((await system.processesOf(folder)).length > 0) return false;
    }
    return true;
  }

  async #open(it: Omit<Starting, 'work'>): Promise<Chrome> {
    const { key, stop, folders } = it;
    const { signal } = stop;
    await this.#closeOpen();
    signal.throwIfAborted();
    const app = await this.#checked(it);
    const chrome = await this.#start(app, join(this.#p.profiles, key), {
      signal,
      folders,
      letGo: it.letGo.signal,
    });
    if (signal.aborted) await chrome.close();
    signal.throwIfAborted();
    this.#now = { key, chrome };
    this.#off = null;
    this.#p.tell('ok', '');
    this.#watch = this.#p.clock.setTimer(WATCH_MS, () => void this.#look());
    return chrome;
  }

  #start(
    app: string,
    profile: string,
    { signal, letGo, folders }: { signal: AbortSignal; letGo: AbortSignal; folders: Set<string> },
  ): Promise<Chrome> {
    const { clock, downloads } = this.#p;
    folders.add(profile);
    let mine: Chrome | null = null;
    const begun = this.#p.start({
      ...{ app, profile, downloads, signal, letGo, refuses: (h: string) => this.#p.refuses(h) },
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
    const { folders } = it;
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
      const begun = this.#start(app, profile, { signal: either, letGo, folders });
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
/** For the owner, on the page of health, and for the bot that wanted a page. */
export const STUCK =
  'The browser was starting and does not come to its end, so it stays off. Restart Xinu Bot, and it works again.';
export const NO_CHROME = 'Google Chrome is not on this Mac. Install it, and the browser works.';

/** In the owner's own folder of apps, or in that of the Mac. */
export function chromeIn(homes: readonly string[], exists: (path: string) => boolean): string | null {
  return homes.map((h) => join(h, 'Google Chrome.app')).find((p) => exists(p)) ?? null;
}
