import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { type EgressCredential, type EgressProxy, PRIME_HOST } from '../../web/egress/proxy.ts';
import { DROPPED, NO_COPY, OURS, PREFERENCES, forbiddenIn } from './flags.ts';
import { type BrowserSystem, type Proc, faultsIn } from './system.ts';

const START_MS = 60_000;
const PRIME_MS = 15_000;
const TRIES = 3;
/** All of a start together, whatever it waits for: then it is told to end. */
export const WHOLE_START_MS = 180_000;
const AGAIN_MS = 500;
/** From the order to close until nothing of it is left. */
const GONE_MS = 10_000;
/** So often in a row the Mac may not say which processes there are. */
const MOST_SILENT = 4;
const LOOK_MS = 250;
/** Rule 4: once before the first page, and once more. */
const SECOND_LOOK_MS = 60_000;
/** One silent answer of a busy Mac is no fault, so it is asked again after this. */
const LOOK_AGAIN_MS = 5000;

export interface ChromeParts {
  clock: Clock;
  system: BrowserSystem;
  proxy(): Pick<EgressProxy, 'issue' | 'revoke'>;
  /** Where Stop finds what to end: `run/processes`. */
  records: string;
  /** For tests alone: no window, and the certificates of their own sites. */
  test?: { headless: boolean; args: string[] };
}
export interface ChromeStart {
  app: string;
  /** The profile folder. */
  profile: string;
  /** Where the library puts what is downloaded before we look at it. */
  downloads: string;
  refuses?: (host: string) => boolean;
  /** Ends it while it starts: nothing of it is left, and `start` fails. */
  signal?: AbortSignal;
  /** Nobody waits for this start any more, and its folder may have another Chrome: from here on it ends nothing there. */
  letGo?: AbortSignal;
  /** It was told to end, by `signal` or because its own time is over. */
  onStop?(): void;
  /** It begins a process on its folder. `launch` settles when the library knows how that went. */
  onLaunch?(launch: Promise<unknown>): void;
  /** Something that no browser of ours may have (rule 4). It is being closed when this is called. */
  onFault(what: string): void;
  onGone(): void;
}

/** The library, only once a browser is needed: until then none of it is in memory. */
const library = async (): Promise<typeof import('playwright-core')> => import('playwright-core');

/** One running Chrome on one profile folder. */
export class Chrome {
  readonly #p: ChromeParts;
  readonly #o: ChromeStart;
  /** Of the profile: whoever is signed in there. */
  readonly profile: BrowserContext;
  readonly #credentials = new Map<BrowserContext, EgressCredential>();
  readonly #public = new Map<string, Promise<BrowserContext>>();
  #recorded: Proc | null = null;
  #look: { cancel(): void } | null = null;
  #closing: Promise<void> | null = null;
  /** Whoever waits for the library, to be told when no process is left. Null: that is so. */
  #waiting: Set<() => void> | null = new Set();
  /** By `clock.elapsed`. */
  readonly startedAt: number;
  commandLine = '';

  private constructor(p: ChromeParts, o: ChromeStart, profile: BrowserContext) {
    [this.#p, this.#o, this.profile] = [p, o, profile];
    this.startedAt = p.clock.elapsed();
  }

  /**
   * It is there with a good way out and nothing that listens, or it is gone again (H4, H5). After its time it is told to
   * end. It settles only when nothing of it is at work any more, however long that takes, for its end goes by the folder
   * and would take the next Chrome there with it. How long somebody waits for that is their own matter (`Running.need`).
   */
  static async start(p: ChromeParts, o: ChromeStart): Promise<Chrome> {
    const limit = new AbortController();
    const timer = p.clock.setTimer(WHOLE_START_MS, () => {
      limit.abort(new XinuError('tool_failed', 'the browser did not start in time'));
    });
    const signal = AbortSignal.any([limit.signal, ...(o.signal === undefined ? [] : [o.signal])]);
    signal.addEventListener('abort', () => o.onStop?.(), { once: true });
    try {
      return await Chrome.#started(p, { ...o, signal });
    } finally {
      timer.cancel();
    }
  }
  static async #started(p: ChromeParts, o: ChromeStart & { signal: AbortSignal }): Promise<Chrome> {
    await notInUse(p, o);
    o.signal.throwIfAborted();
    await mkdir(join(o.profile, 'Default'), { recursive: true, mode: 0o700 });
    await writeFile(join(o.profile, 'Default', 'Preferences'), JSON.stringify(PREFERENCES), {
      ...{ flag: 'wx', mode: 0o600 },
    }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'EEXIST') throw e;
    });
    const { signal } = o;
    const ending: Promise<void>[] = [];
    // The library can wait its whole minute for the first word of a Chrome that was ended. Nobody waits for that with it.
    const ended = Promise.withResolvers<never>();
    ended.promise.catch(() => undefined);
    const stop = (): void => {
      const isGone = endAll(p, o).then((hadSome) => {
        if (hadSome) ended.reject(new XinuError('tool_failed', 'the browser was ended while it started'));
      });
      ending.push(isGone.catch(() => undefined));
    };
    signal.addEventListener('abort', stop, { once: true });
    try {
      for (let n = 1; ; n++) {
        try {
          signal.throwIfAborted();
          const c = await Chrome.#once(p, o, ended.promise);
          if (signal.aborted) await c.close({ atOnce: true });
          signal.throwIfAborted();
          return c;
        } catch (e) {
          // Whatever failed: what did start is ended by its folder, also when the library knows nothing of it.
          await endAll(p, o);
          signal.throwIfAborted();
          if (n === TRIES || !isWayOut(e)) throw e;
          await after(p.clock, AGAIN_MS);
        }
      }
    } finally {
      signal.removeEventListener('abort', stop);
      // It ends whatever runs on this folder, so the next Chrome there begins only after it.
      await Promise.all(ending);
    }
  }

  static async #once(p: ChromeParts, o: ChromeStart, ended: Promise<never>): Promise<Chrome> {
    const credential = await p.proxy().issue({ client: 'chrome', ...refusing(o) });
    try {
      const { chromium } = await library();
      // A wait before this could have been so long that another Chrome has the folder.
      o.signal?.throwIfAborted();
      const launch = chromium.launchPersistentContext(o.profile, {
        executablePath: join(o.app, 'Contents', 'MacOS', 'Google Chrome'),
        ...{ headless: p.test?.headless ?? false, chromiumSandbox: true, viewport: null, permissions: [] },
        ...{ acceptDownloads: true, downloadsPath: o.downloads, timeout: START_MS },
        // The end of the daemon has an order of its own; the library must not run ahead of it.
        ...{ handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false },
        ignoreDefaultArgs: [...DROPPED],
        args: [...OURS, ...(p.test?.args ?? [])],
        proxy: { server: `http://${credential.host}:${credential.port}` },
      });
      o.onLaunch?.(launch);
      const context = await Promise.race([launch, ended]);
      const c = new Chrome(p, o, context);
      c.#credentials.set(context, credential);
      await context.addInitScript(NO_COPY);
      await c.whileOpen(c.#begin(credential));
      return c;
    } catch (e) {
      p.proxy().revoke(credential.id);
      throw e;
    }
  }

  async #begin(credential: EgressCredential): Promise<void> {
    const { system, records, clock } = this.#p;
    const main = mainOf(await system.processesOf(this.#o.profile));
    if (main === undefined) throw new XinuError('tool_failed', 'the browser is not among the processes');
    this.commandLine = main.command;
    await mkdir(records, { recursive: true, mode: 0o700 });
    const { pid, startedAt } = main;
    const file = join(records, `${pid}.json`);
    const boot = await system.boot();
    const record = { pid, startedAt, ...(boot === '' ? {} : { boot }), role: 'browser', group: true };
    await writeFile(`${file}.new`, JSON.stringify(record), { mode: 0o600 });
    await rename(`${file}.new`, file);
    this.#recorded = main;
    const bad = forbiddenIn(main.command.split(' ').filter((a) => !(this.#p.test?.args ?? []).includes(a)));
    if (bad.length > 0) throw new XinuError('tool_failed', `the browser was started with ${bad.join(', ')}`);
    this.profile.on('close', () => void this.close());
    await this.#noFault(credential);
    await prime(clock, await this.blank(), credential);
    this.#look = clock.setTimer(SECOND_LOOK_MS, () => void this.#lookAgain(credential, true));
  }
  async #lookAgain(credential: EgressCredential, isAskedAgain: boolean): Promise<void> {
    try {
      await this.#noFault(credential);
    } catch (e) {
      if (this.#closing !== null) return;
      if (isAskedAgain && !(e instanceof XinuError)) {
        this.#look = this.#p.clock.setTimer(LOOK_AGAIN_MS, () => void this.#lookAgain(credential, false));
        return;
      }
      this.#o.onFault(e instanceof Error ? e.message : 'its sockets cannot be read');
      await this.close();
    }
  }

  async #noFault(credential: EgressCredential): Promise<void> {
    const pids = (await this.processes()).map((p) => p.pid);
    const [fault] = faultsIn(await this.#p.system.socketsOf(pids), credential.port);
    if (fault !== undefined) throw new XinuError('tool_failed', `the browser is stopped: ${fault}`);
  }

  /**
   * The empty page that Chrome opens with. It stays: with its last page a Chrome with a window ends. It is nobody's tab
   * and holds nothing, and it is where the way out is opened anew.
   */
  async blank(): Promise<Page> {
    return this.profile.pages()[0] ?? (await this.profile.newPage());
  }

  /**
   * Settles as `work` does, or fails when this Chrome has ended: the library forgets a page that was under way then, and
   * whoever waited for it, a pause too, would wait for good.
   */
  whileOpen<T>(work: Promise<T>): Promise<T> {
    const { promise, resolve, reject } = Promise.withResolvers<T>();
    const free = (): void => reject(new XinuError('tool_failed', 'the browser is gone'));
    const waiting = this.#waiting;
    waiting?.add(free);
    void work.then(resolve, reject).finally(() => waiting?.delete(free));
    if (waiting === null) free();
    return promise;
  }

  /** The pages of a run on public sites: no cookie of the profile, and none of another run (rule 38). */
  publicFor(runId: string): Promise<BrowserContext> {
    const there = this.#public.get(runId);
    if (there !== undefined) return there;
    const made = this.#empty(runId);
    this.#public.set(runId, made);
    made.catch(() => this.#public.delete(runId));
    return made;
  }

  async #empty(runId: string): Promise<BrowserContext> {
    const browser: Browser | null = this.profile.browser();
    if (browser === null) throw new XinuError('tool_failed', 'the browser is gone');
    const credential = await this.#p.proxy().issue({ client: 'chrome', runId, ...refusing(this.#o) });
    let context: BrowserContext | null = null;
    try {
      const made = browser.newContext({
        ...{ proxy: { server: `http://${credential.host}:${credential.port}` } },
        ...{ acceptDownloads: true, viewport: null, permissions: [] },
      });
      context = await this.whileOpen(made);
      this.#credentials.set(context, credential);
      await context.addInitScript(NO_COPY);
      const page = await context.newPage();
      await prime(this.#p.clock, page, credential);
      await page.close();
      return context;
    } catch (e) {
      if (context !== null) await this.#drop(context);
      else this.#p.proxy().revoke(credential.id);
      throw e;
    }
  }

  /** The last public tab of the run is closed: nothing of what it did there is left. */
  async endPublic(runId: string): Promise<void> {
    const context = this.#public.get(runId);
    this.#public.delete(runId);
    if (context !== undefined) await context.then((c) => this.#drop(c)).catch(() => undefined);
  }
  async #drop(context: BrowserContext): Promise<void> {
    const credential = this.#credentials.get(context);
    this.#credentials.delete(context);
    if (credential !== undefined) this.#p.proxy().revoke(credential.id);
    await this.whileOpen(context.close()).catch(() => undefined);
  }

  /** The part of Chrome that knew the credential has died, so it is told once more, from a page of its own (H3). */
  async reopenWay(context: BrowserContext): Promise<void> {
    const credential = this.#credentials.get(context);
    if (credential === undefined) throw new XinuError('tool_failed', 'the browser is gone');
    const page = await this.whileOpen(context.newPage());
    try {
      await prime(this.#p.clock, page, credential);
    } finally {
      await page.close().catch(() => undefined);
    }
  }

  processes(): Promise<Proc[]> {
    return this.#p.system.processesOf(this.#o.profile);
  }
  async memory(): Promise<number> {
    return this.#p.system.footprint((await this.processes()).map((p) => p.pid));
  }

  /** Resolves when no process of it is left. `atOnce`: without asking, as when memory runs out. */
  close(o: { atOnce?: true } = {}): Promise<void> {
    this.#closing ??= this.#close(o.atOnce === true);
    return this.#closing;
  }
  async #close(atOnce: boolean): Promise<void> {
    try {
      await this.#end(atOnce);
    } finally {
      const waiting = this.#waiting ?? [];
      this.#waiting = null;
      for (const free of waiting) free();
    }
  }
  async #end(atOnce: boolean): Promise<void> {
    this.#look?.cancel();
    if (!atOnce) await within(this.#p.clock, GONE_MS / 2, this.profile.close());
    // The way out ends first, so that nothing goes out while the rest ends.
    for (const c of this.#credentials.values()) this.#p.proxy().revoke(c.id);
    this.#credentials.clear();
    this.#public.clear();
    await endAll(this.#p, this.#o);
    if (atOnce) await within(this.#p.clock, GONE_MS / 2, this.profile.close());
    if (this.#recorded !== null)
      await rm(join(this.#p.records, `${this.#recorded.pid}.json`), { force: true });
    this.#o.onGone();
  }
}

const refusing = (o: ChromeStart): { refuses?: (host: string) => boolean } =>
  o.refuses === undefined ? {} : { refuses: o.refuses };
const isWayOut = (e: unknown): boolean =>
  e instanceof Error && /ERR_PROXY_CONNECTION_FAILED|ERR_TIMED_OUT|no way out/.test(e.message);

export const after = (clock: Clock, ms: number): Promise<void> =>
  new Promise((resolve) => void clock.setTimer(ms, resolve));
/** Waits for it, but no longer, and does not mind how it ends. */
async function within(clock: Clock, ms: number, work: Promise<unknown>): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = clock.setTimer(ms, resolve);
  await Promise.race([promise, work.catch(() => undefined)]);
  timer.cancel();
}

/**
 * Tells Chrome the credential, by one answer to the question of the proxy on a name that only the proxy knows. Chrome
 * then keeps it in memory for this context. Given to the library instead, it would stop every request of every page for
 * as long as Chrome runs, which switches the cache off and breaks sites with a service worker (H3).
 */
async function prime(clock: Clock, page: Page, c: EgressCredential): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  cdp.on('Fetch.requestPaused', (e) => {
    void cdp.send('Fetch.continueRequest', { requestId: e.requestId }).catch(() => undefined);
  });
  cdp.on('Fetch.authRequired', ({ requestId, authChallenge }) => {
    const { username, password } = c;
    const authChallengeResponse =
      authChallenge.source === 'Proxy'
        ? { response: 'ProvideCredentials' as const, username, password }
        : { response: 'CancelAuth' as const };
    void cdp.send('Fetch.continueWithAuth', { requestId, authChallengeResponse }).catch(() => undefined);
  });
  const patterns = [{ urlPattern: `http://${PRIME_HOST}/*` }];
  await cdp.send('Fetch.enable', { handleAuthRequests: true, patterns });
  for (let n = 1; ; n++) {
    try {
      const answer = await page.goto(`http://${PRIME_HOST}/`, { timeout: PRIME_MS });
      if (answer?.status() !== 200) throw new XinuError('tool_failed', 'the browser has no way out');
      break;
    } catch (e) {
      if (n === TRIES || !isWayOut(e)) throw e;
      await after(clock, AGAIN_MS);
    }
  }
  await cdp.send('Fetch.disable');
  await cdp.detach();
  await page.goto('about:blank');
}

const mainOf = (ps: readonly Proc[]): Proc | undefined =>
  ps.find((p) => !p.command.includes('--type=') && !p.command.includes('crashpad'));

type Folder = Pick<ChromeStart, 'profile' | 'letGo'>;

/** Rule 7. One of our own that a crash left is ended, by our record of it. Anybody else's stands, as does its lock. */
async function notInUse(p: ChromeParts, o: Folder): Promise<void> {
  const { profile } = o;
  const ps = await p.system.processesOf(profile);
  if (ps.length === 0) return;
  const main = mainOf(ps);
  if (main !== undefined) {
    const text = await readFile(join(p.records, `${main.pid}.json`), 'utf8').catch(() => '{}');
    const { role, startedAt } = JSON.parse(text) as { role?: unknown; startedAt?: unknown };
    if (role !== 'browser' || startedAt !== main.startedAt)
      throw new XinuError('conflict', 'another program uses the profile of the browser');
  }
  await endAll(p, o);
}

/** Only for a folder that `notInUse` has let us have: whatever is on it then is ours. True: something was, and is gone. */
async function endAll(p: ChromeParts, { profile, letGo }: Folder): Promise<boolean> {
  const end = p.clock.elapsed() + GONE_MS;
  for (let [signals, silent] = [0, 0]; ; await after(p.clock, LOOK_MS)) {
    try {
      const left = await p.system.processesOf(profile);
      if (letGo?.aborted === true) return false;
      if (left.length === 0) return signals > 0;
      await p.system.end(left, signals++ === 0 ? 'SIGTERM' : 'SIGKILL', () => letGo?.aborted !== true);
      silent = 0;
    } catch (e) {
      // A Mac that is full of other work can be too slow to say which there are: it is asked again, or they would stay.
      if (++silent >= MOST_SILENT) throw e;
    }
    if (letGo?.aborted === true) return false;
    // Nobody is given up on who was not told to end.
    if (signals > 2 && p.clock.elapsed() > end)
      throw new XinuError('conflict', 'the profile of the browser is in use and does not get free');
  }
}
