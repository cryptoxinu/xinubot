import { chmodSync, lstatSync, rmSync } from 'node:fs';
import { type Server, createServer } from 'node:net';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { systemClock } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import type { Clock } from '../ports.ts';
import { signProof } from './identity.ts';
import { type Address, loopback } from './loopback.ts';
import type { LinkOwn } from '../link/choice.ts';
import type { SqlDriver } from '../store/index.ts';
import type { Door, IdentityKey, LinkAdmission, LinkHost, LinkList, Listener } from './ports.ts';

/** The name under which every request of the link comes, whatever carried it. */
export const LINK_NAME = 'xinu';
const GATEWAY = 'gateway.sock';
const PAIRING = 'pairing.sock';
/** The system takes no longer name for a socket, in bytes, on a Mac. */
const MAX_PATH = 103;
/** Its path is as long tomorrow. Every other reason may pass, and the owner may have no other way to this Mac. */
const AGAIN_MS = 60_000;
export const TOO_LONG =
  'Your devices cannot reach this Mac, because the path of the folder with the data of Xinu Bot is too long. Xinu Bot works on meanwhile.';
export const NOT_OPEN =
  'Your devices cannot reach this Mac, because the way in for them could not be opened. It is tried again every minute, and Xinu Bot works on meanwhile.';
/** How long a connection of an ended code has for the answer that is on its way. */
const LAST_WORDS_MS = 500;
/** So many revoked devices still hear that they were. */
const MAX_GONE = 200;
/** Our relay lets one in for so long, to hear it (R-585). */
const HEARS_MS = 30 * 86_400_000;
const RETRY_MS = [100, 250, 500, 1000, 5000];
const LINK_KEY = /^[0-9a-f]{64}$/;

export const isLinkKey = (text: string): boolean => LINK_KEY.test(text);

/** A socket in a folder that only the owner's account can enter. One that a crash left behind is taken away. */
export async function serveAt(
  path: string,
  take: (c: Duplex) => void,
  failed: (e: Error) => void,
): Promise<Server> {
  if (Buffer.byteLength(path) > MAX_PATH)
    throw new XinuError('invalid_argument', 'the path of the data folder is too long for a socket');
  const there = lstatSync(path, { throwIfNoEntry: false });
  if (there !== undefined && !there.isSocket())
    throw new XinuError('conflict', 'something that is no socket is in the place of the socket');
  // The lock of the data folder is held, so nobody listens there.
  rmSync(path, { force: true });
  const server = createServer({ allowHalfOpen: true }, take);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => {
      server.off('error', reject);
      server.on('error', failed);
      resolve();
    });
  });
  try {
    chmodSync(path, 0o600);
  } catch (e) {
    server.close();
    throw e;
  }
  return server;
}

/**
 * The ways into the daemon (R-351): `run/gateway.sock` for whoever `xinu-link` admitted and for programs of this
 * account, `run/pairing.sock` while a code is open, and a port of this Mac where the start asked for one. A socket that
 * cannot be made costs the link and never the daemon: `fault` says why.
 */
export function waysIn(o: { run: string; address: Address | null; clock?: Clock }): Listener {
  const { clock = systemClock } = o;
  const port = o.address === null ? null : loopback(o.address);
  const lasting: Door = { names: [LINK_NAME], pairingOnly: false };
  const byCode: Door = { names: [LINK_NAME], pairingOnly: true };
  let gateway: Server | null = null;
  /** The door for a code: whether it should be open, and the work on it, one step after the other. */
  let wanted = false;
  let door: Server | null = null;
  let steps: Promise<void> = Promise.resolve();
  const guests = new Set<Duplex>();
  let take: ((c: Duplex, from?: Door) => void) | null = null;
  let failed: (e: Error) => void = () => undefined;
  let fault: string | null = null;
  let changed: () => void = () => undefined;
  let again: { cancel(): void } | null = null;

  const letIn = (c: Duplex): void => {
    guests.add(c);
    c.on('close', () => guests.delete(c));
    if (wanted) take?.(c, byCode);
    else c.destroy();
  };
  const shut = (): void => {
    door?.close();
    door = null;
    const left = [...guests];
    clock.setTimer(LAST_WORDS_MS, () => left.forEach((c) => c.destroy()));
  };
  const step = async (): Promise<void> => {
    if (take === null || !wanted) shut();
    else door ??= await serveAt(join(o.run, PAIRING), letIn, failed);
  };
  const say = (now: string | null): void => {
    if (now === fault) return;
    fault = now;
    changed();
  };
  const openGateway = async (): Promise<void> => {
    try {
      const server = await serveAt(join(o.run, GATEWAY), (c) => take?.(c, lasting), failed);
      if (take === null) {
        server.close();
        return;
      }
      gateway = server;
      say(null);
    } catch (e) {
      const isTooLong = e instanceof XinuError && e.code === 'invalid_argument';
      // Said once, and not again with each try.
      if (fault === null) failed(e as Error);
      if (!isTooLong && take !== null) again = clock.setTimer(AGAIN_MS, () => void openGateway());
      say(isTooLong ? TOO_LONG : NOT_OPEN);
    }
  };

  return {
    get address() {
      return port?.address ?? null;
    },
    get names() {
      return port?.names ?? [];
    },
    get port() {
      return port?.port ?? 0;
    },
    get fault() {
      return fault;
    },
    watch: (fn) => void (changed = fn),
    async open(given, onFailure) {
      failed = onFailure;
      await port?.open(given, onFailure);
      take = given;
      await openGateway();
    },
    pairing(open) {
      wanted = open;
      // One that came with an earlier code is no guest of the next.
      if (!open) shut();
      const done = steps.then(step);
      steps = done.catch((e: unknown) => failed(e as Error));
      return done;
    },
    close() {
      take = null;
      wanted = false;
      again?.cancel();
      shut();
      gateway?.close();
      port?.close();
    },
  };
}

/** The daemon's word that this device was revoked, for whoever has its key pinned. */
export const goneWord = (key: IdentityKey, id: string): string =>
  signProof(key, { v: 1, kind: 'device', id, refs: [] }).sig;

/** The list behind the link: read from the rows each time, so it cannot differ from them. */
export class Admission implements LinkAdmission {
  readonly #h: () => Host;
  readonly #fault: () => string | null;
  readonly #own: (r: Pick<SqlDriver, 'prepare'>) => LinkOwn | null;
  readonly #fns: (() => void)[] = [];
  #code: string | null = null;
  #offered: readonly string[] = [];
  /** By device. A signature is made once. */
  readonly #words = new Map<string, string>();

  /** `fault`: why nobody can come in over the link now, or null. `own`: the relay of the owner's own, or null. */
  constructor(
    host: () => Host,
    fault: () => string | null = () => null,
    own: (r: Pick<SqlDriver, 'prepare'>) => LinkOwn | null = () => null,
  ) {
    this.#h = host;
    this.#fault = fault;
    this.#own = own;
  }

  /** The gateway serves from now on: whoever is enrolled or revoked changes the list. */
  open(): () => void {
    return this.#h().store.onCommit((events) => {
      if (events.some((e) => e.type === 'device.changed' || e.type === 'device.enrolled')) this.#tell();
    });
  }

  keys(): string[] {
    const { devices } = this.list();
    return this.#code === null ? devices : [...devices, this.#code];
  }

  codeKey(): string | null {
    return this.#code;
  }

  changed(fn: () => void): void {
    this.#fns.push(fn);
  }

  list(): LinkList {
    const { store } = this.#h();
    const rows = store.readTx((r) =>
      r
        .prepare(
          "SELECT link_pub FROM devices WHERE state = 'enrolled' AND link_pub IS NOT NULL ORDER BY link_pub",
        )
        .all(),
    );
    const devices = rows.map((r) => String(r['link_pub']));
    const gone = this.#gone(new Set(devices));
    const off = this.#fault();
    const own = store.readTx((r) => this.#own(r));
    return {
      devices,
      ...(this.#code === null ? {} : { code: this.#code }),
      ...(this.#offered.length === 0 ? {} : { offered: [...this.#offered] }),
      ...(gone.length === 0 ? {} : { gone }),
      ...(off === null ? {} : { off }),
      ...(own === null ? {} : { own }),
    };
  }

  /**
   * A device that was revoked gets no byte through, so it could not hear the refusal that makes it clear itself. Its
   * call is closed with the daemon's own word on it instead. One that only a restore revoked pairs again and keeps what
   * it has.
   */
  #gone(listed: ReadonlySet<string>): NonNullable<LinkList['gone']> {
    const ledger = this.#h().optional('ledgerPort');
    const rows = this.#h().store.readTx((r) =>
      r
        .prepare(
          `SELECT id, sign_key_id, link_pub, revoked_at FROM devices
           WHERE state = 'revoked' AND link_pub IS NOT NULL
           ORDER BY revoked_at DESC, id LIMIT ${MAX_GONE}`,
        )
        .all(),
    );
    return rows
      .map((r) => ({
        ...{ id: String(r['id']), key: String(r['link_pub']), sign: String(r['sign_key_id']) },
        until: Number(r['revoked_at']) + HEARS_MS,
      }))
      .filter((d) => !listed.has(d.key) && (ledger === null || ledger.revoked(d.id, d.sign)))
      .map((d) => ({ key: d.key, word: this.#word(d.id), until: d.until }));
  }

  #word(id: string): string {
    const word = this.#words.get(id) ?? goneWord(this.#h().port('identity'), id);
    this.#words.set(id, word);
    return word;
  }

  /** The key of the code that is open now, or null when none is. */
  setCode(key: string | null): void {
    if (key === this.#code) return;
    this.#code = key;
    this.#tell();
  }

  /** The keys of new Macs that Xinu Host may dial. They may not call, so `keys` does not name them (R-519). */
  setOffered(keys: readonly string[]): void {
    if (keys.join() === this.#offered.join()) return;
    this.#offered = keys;
    this.#tell();
  }

  /** Whether somebody may come in who reaches the pairing routes alone. */
  get hasGuests(): boolean {
    return this.#code !== null || this.#offered.length > 0;
  }

  #tell(): void {
    for (const fn of this.#fns) fn();
  }
}

/**
 * Tells Xinu Host the list at the start and at each change. Always the newest one, one call at a time, and again until
 * it was taken: a key that was revoked must not stay because one call failed.
 */
export class AdmissionFeed {
  readonly #h: () => Host;
  readonly #admission: Admission;
  #due = false;
  #sending = false;
  #closed = false;
  #failures = 0;
  #timer: { cancel(): void } | null = null;
  #waiting: (() => void)[] = [];

  constructor(host: () => Host, admission: Admission) {
    this.#h = host;
    this.#admission = admission;
    admission.changed(() => this.send());
  }

  send(): void {
    this.#due = true;
    if (!this.#sending) void this.#run();
  }

  /** Resolves once Xinu Host has taken the list as it is now. While it does not answer this waits. */
  settled(): Promise<void> {
    if (!this.#due && !this.#sending) return Promise.resolve();
    return new Promise((resolve) => this.#waiting.push(resolve));
  }

  async #run(): Promise<void> {
    const host: LinkHost | null = this.#h().optional('linkHost');
    if (host === null) return;
    this.#sending = true;
    this.#timer?.cancel();
    try {
      while (this.#due && !this.#closed) {
        this.#due = false;
        await host.admit(this.#admission.list());
        this.#failures = 0;
      }
      for (const taken of this.#waiting.splice(0)) taken();
    } catch (e) {
      this.#h().log.error('link.not_told', e);
      this.#due = true;
      const wait = RETRY_MS[Math.min(this.#failures++, RETRY_MS.length - 1)] ?? 0;
      if (!this.#closed) this.#timer = this.#h().clock.setTimer(wait, () => this.send());
    } finally {
      this.#sending = false;
    }
  }

  close(): void {
    this.#closed = true;
    this.#timer?.cancel();
  }
}
