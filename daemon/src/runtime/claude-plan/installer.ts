/** The installation of one vendor's pinned program: asked for by the owner, followed by them, and looked at before each start. */
import type { Host } from '../../host.ts';
import type { PlanDoor } from '../../models/plan-door.ts';
import { XinuError } from '../../errors.ts';
import type { GuardedDialer } from '../../web/egress/dialer.ts';
import { Http } from '../../web/http.ts';
import {
  type FetchTarball,
  type Installed,
  type Pins,
  type Ready,
  checkInstalledFast,
  installPinned,
  verifyInstalled,
} from './install.ts';

/** The ceiling on one tarball the installer will read through the egress (a platform binary is the largest). */
const MAX_TARBALL_BYTES = 256 * 1024 * 1024;
/**
 * The longest one tarball fetch may go SILENT, reset on every byte (LN-25): a stalled connection is given up quickly,
 * while an honest but slow large download (the platform binary can be well over 100 MB) is not cut off by a short
 * whole-fetch cap. An absolute ceiling still bounds the whole fetch, generously, as a final backstop.
 */
const TARBALL_IDLE_MS = 120_000;
const TARBALL_TOTAL_MS = 30 * 60_000;

/**
 * A tarball fetch over the one guarded egress (the web lane's dialer), looked up when install runs so the web lane need
 * not have started first.
 */
export function guardedFetch(h: Host, credentialId: string): FetchTarball {
  return async (url) => {
    const dialer: GuardedDialer = h.port('guardedDialer');
    const http = new Http({ dialer: () => dialer, clock: h.clock });
    // The timeout is Http's own, through the clock (totalMs); the signal is only an external cancel hook, and
    // this fetch has none, so a never-aborting one stands in. Using AbortSignal.timeout here would dodge the clock.
    const got = await http.ask({
      url: new URL(url),
      signal: new AbortController().signal,
      totalMs: TARBALL_TOTAL_MS,
      idleMs: TARBALL_IDLE_MS,
      maxBytes: MAX_TARBALL_BYTES,
      asker: { credentialId },
    });
    if (got.status !== 200)
      throw new XinuError('tool_failed', `the registry answered ${got.status} for ${url}`);
    return got.body;
  };
}

export class Installer {
  /** The progress line of a running install, and the last failure, both read by the owner's `status` (LN-15). */
  installing: string | null = null;
  lastError: string | null = null;
  readonly #o: InstallerParts;
  #running: Promise<void> = Promise.resolve();

  constructor(o: InstallerParts) {
    this.#o = o;
  }
  get #at(): { dataDir: string; pins: Pins; platform?: string } {
    const { dataDir, pins, platform } = this.#o;
    return { dataDir, pins, ...(platform === undefined ? {} : { platform }) };
  }

  /** Every byte of it, against the pins. */
  check(): Promise<Ready> {
    return verifyInstalled(this.#at);
  }
  /** Before each start: has a file changed since? */
  checkFast(): Promise<Ready> {
    return checkInstalledFast(this.#at);
  }
  async install(): Promise<Installed> {
    const { log, fetch, name, onInstalled } = this.#o;
    const done = await installPinned({
      ...this.#at,
      fetch,
      log: (m) => {
        this.installing = m;
        log().info(`${name}.install`, { step: m });
      },
    });
    await onInstalled(done);
    return done;
  }
  /** Waits for the installation that runs, or for one that this begins. Rejects when it fails. */
  async installed(): Promise<void> {
    this.start();
    await this.#running;
    if (this.lastError !== null) throw new XinuError('tool_failed', this.lastError);
  }
  /** Without waiting. A second call while one runs is ignored (installs are serialized anyway). */
  start(): void {
    if (this.installing !== null) return;
    this.installing = 'starting';
    this.lastError = null;
    this.#running = this.install()
      .then(() => undefined)
      .catch((e: unknown) => {
        this.lastError = e instanceof Error ? e.message : String(e);
        this.#o.log().error(`${this.#o.name}.install`, e, {});
      })
      .finally(() => {
        this.installing = null;
      });
  }
  /** As the owner's page of the sign-ins shows it. */
  step(isReady: boolean): ReturnType<PlanDoor['program']> {
    if (isReady) return { step: 'ready' };
    if (this.installing !== null) return { step: 'installing' };
    return this.lastError === null ? { step: 'not_installed' } : { step: 'failed', reason: this.lastError };
  }
}

export interface InstallerParts {
  /** How the log names it. */
  name: string;
  dataDir: string;
  pins: Pins;
  platform?: string;
  fetch: FetchTarball;
  log: () => Host['log'];
  onInstalled: (done: Installed) => Promise<void> | void;
}
