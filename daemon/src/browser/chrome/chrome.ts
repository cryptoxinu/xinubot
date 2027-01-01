import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { pause } from '../../clock.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { HomeDevice } from '../../policy/hard-blocks.ts';
import { type EgressCredential, type EgressProxy, PRIME_HOST } from '../../web/egress/proxy.ts';
import { DROPPED, NO_COPY, OURS, PREFERENCES, forbiddenIn } from './flags.ts';
import { GONE_MS, ProfileFolder, START_MS, occupied } from './folder.ts';
import { ChromeGroup } from './group.ts';
import { contextWithoutWorkers } from './no-workers.ts';
import { type BrowserSystem, type Proc, faultsIn, pinExecutable } from './system.ts';

const PRIME_MS = 15_000;
const TRIES = 3;
/** All of a start together, whatever it waits for: then it is told to end. */
export const WHOLE_START_MS = 180_000;
const AGAIN_MS = 500;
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
  /** It was told to end, by `signal` or because its own time is over. */
  onStop?(): void;
  /** What it begins and ends, before it does either. */
  onFolder?(folder: ProfileFolder): void;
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
  readonly #folder: ProfileFolder;
  /** Of the profile: whoever is signed in there. */
  readonly profile: BrowserContext;
  readonly #credentials = new Map<BrowserContext, EgressCredential>();
  readonly #public = new Map<string, Promise<BrowserContext>>();
  #look: { cancel(): void } | null = null;
  #closing: Promise<void> | null = null;
  /** Whoever waits for the library, to be told when no process is left. Null: that is so. */
  #waiting: Set<() => void> | null = new Set();
  /** By `clock.elapsed`. */
  readonly startedAt: number;
  commandLine = '';

  private constructor(p: ChromeParts, o: ChromeStart, folder: ProfileFolder, profile: BrowserContext) {
    [this.#p, this.#o, this.#folder, this.profile] = [p, o, folder, profile];
    this.startedAt = p.clock.elapsed();
  }

  /**
   * It is there with a good way out and nothing that listens, or it is gone again (H4, H5). After its time it is told to
   * end. When it fails, `folder.isClear` says whether that end was seen.
   */
  static async start(p: ChromeParts, o: ChromeStart): Promise<Chrome> {
    const limit = new AbortController();
    const timer = p.clock.setTimer(WHOLE_START_MS, () => {
      limit.abort(new XinuError('tool_failed', 'the browser did not start in time'));
    });
    const signal = AbortSignal.any([limit.signal, ...(o.signal === undefined ? [] : [o.signal])]);
    signal.addEventListener('abort', () => o.onStop?.(), { once: true });
    const folder = new ProfileFolder(p, o.profile);
    o.onFolder?.(folder);
    try {
      return await Chrome.#started(p, { ...o, signal }, folder);
    } finally {
      timer.cancel();
    }
  }
  static async #started(
    p: ChromeParts,
    o: ChromeStart & { signal: AbortSignal },
    folder: ProfileFolder,
  ): Promise<Chrome> {
    const { signal } = o;
    signal.throwIfAborted();
    // Whoever closes it does not wait for a Mac that says nothing. What is being ended there the folder knows.
    const told = Promise.withResolvers<never>();
    told.promise.catch(() => undefined);
    signal.addEventListener('abort', () => told.reject(signal.reason as Error), { once: true });
    await Promise.race([folder.prepare(signal), told.promise]);
    signal.throwIfAborted();
    await mkdir(join(o.profile, 'Default'), { recursive: true, mode: 0o700 });
    await writeFile(join(o.profile, 'Default', 'Preferences'), JSON.stringify(PREFERENCES), {
      ...{ flag: 'wx', mode: 0o600 },
    }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'EEXIST') throw e;
    });
    // The library can wait its whole minute for the first word of a Chrome that was ended, or for good. Nobody waits with it.
    const ended = Promise.withResolvers<never>();
    ended.promise.catch(() => undefined);
    const stop = (): void => {
      const why = (): void => ended.reject(signal.reason as Error);
      folder.clear().then(why, why);
    };
    signal.addEventListener('abort', stop, { once: true });
    try {
      for (let n = 1; ; n++) {
        try {
          return await Chrome.#once(p, o, folder, ended.promise);
        } catch (e) {
          signal.throwIfAborted();
          if (n === TRIES || !folder.isClear || !isWayOut(e)) throw e;
          await after(p.clock, AGAIN_MS);
          signal.throwIfAborted();
          await Promise.race([folder.prepare(signal), told.promise]);
        }
      }
    } finally {
      signal.removeEventListener('abort', stop);
    }
  }

  /** One launch. When it fails, what it began was told to end first, and only once: by the Chrome, if there is one yet. */
  static async #once(
    p: ChromeParts,
    o: ChromeStart & { signal: AbortSignal },
    folder: ProfileFolder,
    ended: Promise<never>,
  ): Promise<Chrome> {
    const credential = await p.proxy().issue({ client: 'chrome', ...refusing(o) });
    let c: Chrome | null = null;
    try {
      const { chromium } = await library();
      // The sign-ins of the last time come back, and none of its pages: nobody has asked for those.
      await rm(join(o.profile, 'Default', 'Sessions'), { recursive: true, force: true });
      // After the last wait before it: one that was told to end begins nothing any more.
      o.signal.throwIfAborted();
      const executablePath = join(o.app, 'Contents', 'MacOS', 'Google Chrome');
      const pin = pinExecutable(executablePath);
      const marker = `--xinu-launch=${randomUUID()}`;
      const group = new ChromeGroup(marker);
      const launchAt = p.clock.now();
      const launch = chromium.launchPersistentContext(o.profile, {
        executablePath,
        ...{ headless: p.test?.headless ?? false, chromiumSandbox: true, viewport: null, permissions: [] },
        ...{ acceptDownloads: true, downloadsPath: o.downloads, timeout: START_MS },
        // The end of the daemon has an order of its own; the library must not run ahead of it.
        ...{ handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false },
        ignoreDefaultArgs: [...DROPPED],
        args: [...OURS, marker, ...(p.test?.args ?? [])],
        proxy: { server: `http://${credential.host}:${credential.port}` },
      });
      folder.begins(launch, pin, marker, launchAt, group);
      const context = await Promise.race([launch, ended]);
      c = new Chrome(p, o, folder, context);
      c.#credentials.set(context, credential);
      await Promise.race([c.whileOpen(c.#begin(credential, o.signal)), ended]);
      o.signal.throwIfAborted();
      return c;
    } catch (e) {
      p.proxy().revoke(credential.id);
      // What did start is ended by its folder, also when the library knows nothing of it. Whether it is, the folder says.
      await (c === null ? folder.clear() : c.close({ atOnce: true })).catch(() => undefined);
      if (folder.occupied) throw occupied();
      throw e;
    }
  }

  async #begin(credential: EgressCredential, signal: AbortSignal): Promise<void> {
    const { clock } = this.#p;
    // Before anything else: from here on its end is heard of.
    this.profile.on('close', () => void this.close());
    await this.profile.addInitScript(NO_COPY);
    const main = await this.#folder.main(signal);
    if (main === undefined) throw new XinuError('tool_failed', 'the browser is not among the processes');
    this.commandLine = main.command;
    await this.#folder.record(main, signal);
    const bad = forbiddenIn(main.command.split(' ').filter((a) => !(this.#p.test?.args ?? []).includes(a)));
    if (bad.length > 0) throw new XinuError('tool_failed', `the browser was started with ${bad.join(', ')}`);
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
      void this.close();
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

  /**
   * The pages of a run on public sites: no cookie of the profile, and none of another run (rule 38). Those of a device at
   * home have a way out of their own that leads there alone, so no page of the web is ever beside them (R-732). No
   * service worker begins in them, for no guard of a page would be asked about what it sends.
   */
  publicFor(runId: string, home?: HomeDevice): Promise<BrowserContext> {
    const key = home === undefined ? runId : `${runId} ${home.host} ${home.address}:${home.port}`;
    const there = this.#public.get(key);
    if (there !== undefined) return there;
    const made = this.whileOpen(this.#empty(runId, home));
    this.#public.set(key, made);
    made.catch(() => this.#public.delete(key));
    return made;
  }

  async #empty(runId: string, home?: HomeDevice): Promise<BrowserContext> {
    const browser: Browser | null = this.profile.browser();
    if (browser === null) throw new XinuError('tool_failed', 'the browser is gone');
    const credential = await this.#p.proxy().issue({
      ...{ client: 'chrome', runId, ...refusing(this.#o) },
      ...(home === undefined ? {} : { home }),
    });
    let context: BrowserContext | null = null;
    try {
      const made = contextWithoutWorkers(browser, {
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
    const mine = [...this.#public].filter(([key]) => key === runId || key.startsWith(`${runId} `));
    for (const [key] of mine) this.#public.delete(key);
    await Promise.all(
      mine.map(async ([, context]) => {
        // One that never came to be has nothing to close.
        const c = await context.catch(() => null);
        if (c !== null) await this.#drop(c);
      }),
    );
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
    return this.#folder.processes();
  }
  async memory(): Promise<number> {
    return this.#p.system.footprint((await this.processes()).map((p) => p.pid));
  }

  /**
   * Resolves when no process of it is left, for everybody who asks. `atOnce`: without asking, as when memory runs out. When
   * that cannot be shown it fails, and whoever asks after that tries again; who does not wait for it need not listen.
   */
  close(o: { atOnce?: true } = {}): Promise<void> {
    if (this.#closing !== null) return this.#closing;
    const work = this.#close(o.atOnce === true);
    this.#closing = work;
    work.catch(() => (this.#closing = null));
    return work;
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
    this.#folder.stopRecording();
    this.#look?.cancel();
    if (!atOnce) await this.#closeProfile();
    // The way out ends first, so that nothing goes out while the rest ends.
    for (const c of this.#credentials.values()) this.#p.proxy().revoke(c.id);
    this.#credentials.clear();
    this.#public.clear();
    await this.#folder.clear();
    if (atOnce) await this.#closeProfile();
    this.#o.onGone();
  }
  /** Waits for the library and its pages, but not for long, and no longer than there is a Chrome. */
  #closeProfile(): Promise<void> {
    const over = new AbortController();
    void this.profile
      .close()
      .catch(() => undefined)
      .then(() => over.abort());
    const { emptied } = this.#folder;
    const signal = emptied === undefined ? over.signal : AbortSignal.any([over.signal, emptied]);
    return pause(this.#p.clock, GONE_MS / 2, signal);
  }
}

const refusing = (o: ChromeStart): { refuses?: (host: string) => boolean } =>
  o.refuses === undefined ? {} : { refuses: o.refuses };
const isWayOut = (e: unknown): boolean =>
  e instanceof Error && /ERR_PROXY_CONNECTION_FAILED|ERR_TIMED_OUT|no way out/.test(e.message);

export const after = (clock: Clock, ms: number): Promise<void> =>
  new Promise((resolve) => void clock.setTimer(ms, resolve));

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
