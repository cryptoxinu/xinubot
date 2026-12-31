import { lookup } from 'node:dns/promises';
import { type Socket, connect as connectTo, isIP } from 'node:net';
import { withDeadline } from '../../clock.ts';
import { XinuError } from '../../errors.ts';
import type { HomeDevice } from '../../policy/hard-blocks.ts';
import type { Clock } from '../../ports.ts';
import { type OwnNetwork, hostOf, ownNetworks, refusedAddress, refusedHost } from './addresses.ts';
import { homeAddresses, isOutside } from './home-address.ts';
import { deviceAt, refusedDevice } from './home-device.ts';
import type { Asker, EgressLog, OpenLine } from './log.ts';
import { OneLookUp } from './one-look-up.ts';
import { ownLine } from './own-line.ts';

export interface DialOpts extends Asker {
  signal?: AbortSignal;
  /** The one address of this Mac that may be reached: a model server that the owner confirmed (rule 33). */
  localEndpoint?: { host: string; port: number };
  /** Of Chrome alone: the one device at home that the owner has signed. It goes to this number and nowhere else (R-732). */
  home?: HomeDevice;
  /** For what the owner has just signed: it goes out also while Xinu Bot is paused. A pause after it still cuts it. */
  whilePaused?: true;
}
/** The only way out for the proxy and for fetch: it looks a name up once, checks all answers, and uses those. */
export interface GuardedDialer {
  connect(host: string, port: number, o: DialOpts): Promise<Socket>;
  /** Hears what a site over TLS says of the time, on an answer that was asked for anyway. Nothing is asked for it. */
  dated?(host: string, date: string | undefined, askedAt: number): void;
}

/** What touches the network. Tests put their own in its place; only `home` lets one private address pass. */
export interface NetworkParts {
  resolve(host: string): Promise<string[]>;
  open(address: string, port: number): Socket;
  /** To a program on this Mac. */
  openLocal(address: string, port: number, signal: AbortSignal): Promise<Socket>;
  own(): OwnNetwork[];
  /** By which addresses the internet sees this home. Asked for whoever may reach every public one, the router's own too. */
  home?(clock: Clock): Promise<string[]>;
}
export const realNetwork: NetworkParts = {
  resolve: async (host) => (await lookup(host, { all: true, order: 'verbatim' })).map((a) => a.address),
  open: (address, port) => connectTo({ host: address, port }),
  openLocal: ownLine,
  own: ownNetworks,
  home: homeAddresses,
};
const ofMachine = (client: Asker['client']): boolean => client === 'machine' || client === 'machine_shell';
/** The clients that no list of hosts holds back, and a job whose list a bot has helped to write. */
const reachesAll = (client: Asker['client']): boolean => client === 'chrome' || ofMachine(client);
/** A provider gives a home another address now and then. */
const HOME_KEPT_MS = 10 * 60_000;
/** Whoever has not said it by then does not know it. */
const HOME_LOOK_MS = 10_000;
/** Nobody asked for so long that this Mac may have slept, and may stand somewhere else under the same address. */
const HOME_COUNTS_MS = 60 * 60_000;
/** What is known of the home's outer addresses. */
interface Home {
  networks: OwnNetwork[];
  /** Somebody has just said which one it is. */
  isKnown: boolean;
}
const NOWHERE: Home = { networks: [], isKnown: false };
/** One look for it, which all share. */
interface HomeLook {
  at: number;
  /** The networks that this Mac was in. */
  on: string;
  /** Ends within ten seconds. */
  asked: Promise<Home>;
  /** What counts now: the answer. Until it is there, the one before it, or null in another network. */
  counts: Home | null;
}

/** Ten seconds until the connection stands, the look-up included (rule 20). */
const CONNECT_MS = 10_000;
/** So long an address may take while another is left. */
const NEXT_MS = 3_000;
const MOST_ADDRESSES = 4;

export const refusal = (reason: string): XinuError =>
  new XinuError('policy_blocked', 'this address is not on the public internet, so it is not opened', {
    reason,
  });

type Refuse = (reason: string, e?: XinuError) => never;

export class Dialer implements GuardedDialer {
  readonly #net: NetworkParts;
  readonly #clock: Clock;
  readonly #log: EgressLog;
  readonly #open = new Set<Socket>();
  /** The connections to this Mac itself that do not stand yet. */
  readonly #making = new Set<AbortController>();
  /** Counts the pauses, so that a connection begun before one does not come up after it. */
  #pauses = 0;
  #home: HomeLook | null = null;
  /** The names that a bot's Mac asks for. It may hold up its own, and not those of Chrome, a fetch or a connector. */
  readonly #machineNames = new OneLookUp();
  readonly #isPaused: () => boolean;

  readonly dated: NonNullable<GuardedDialer['dated']>;

  constructor(o: {
    net?: NetworkParts;
    clock: Clock;
    log: EgressLog;
    paused: () => boolean;
    dated?: GuardedDialer['dated'];
  }) {
    this.dated = o.dated ?? (() => undefined);
    this.#net = o.net ?? realNetwork;
    this.#clock = o.clock;
    this.#log = o.log;
    this.#isPaused = o.paused;
  }

  async connect(given: string, port: number, o: DialOpts): Promise<Socket> {
    const { client, credentialId, runId, source } = o;
    const asker: Asker = {
      ...{ client, credentialId },
      ...(runId === undefined ? {} : { runId }),
      ...(source === undefined ? {} : { source }),
    };
    const host = hostOf(given);
    const attempt = { ...asker, host: host ?? given, port };
    const refuse: Refuse = (reason, e = refusal(reason)) => {
      this.#log.refuse(attempt, reason);
      throw e;
    };
    if (this.#isPaused() && o.whilePaused !== true) return refuse('paused', paused());
    if (host === null) return refuse('no_host');
    if (!Number.isInteger(port) || port < 1 || port > 65_535) return refuse('port');

    const over = this.#deadline(o.signal);
    const pauses = this.#pauses;
    try {
      const isLocal = isLocalEndpoint(host, port, o);
      const addresses = isLocal
        ? host === 'localhost'
          ? ['127.0.0.1', '::1']
          : [host]
        : o.home === undefined
          ? await this.#checked(host, over.signal, refuse, client)
          : [this.#device(o.home, { host, port, client }, refuse)];
      let last: unknown;
      for (const [i, address] of addresses.entries()) {
        if (this.#pauses !== pauses) return refuse('paused', paused());
        const line = this.#log.open({ ...attempt, address });
        const more = i < addresses.length - 1;
        try {
          const s = isLocal
            ? await this.#dialLocal(address, port, over.signal)
            : await this.#dial(address, port, over.signal, more);
          return this.#counted(s, line);
        } catch (e) {
          line.end({ bytesIn: 0, bytesOut: 0 });
          last = e;
          if (over.signal.aborted) break;
        }
      }
      throw over.why() ?? last;
    } finally {
      over.end();
    }
  }

  /** The number that the owner has signed, looked at anew: nobody is asked for the name again, so it leads nowhere else. */
  #device(home: HomeDevice, to: { host: string; port: number; client: string }, refuse: Refuse): string {
    if (to.client !== 'chrome' || to.host !== home.host || to.port !== home.port)
      return refuse('not_allowed');
    const why = refusedDevice(home.address, this.#net.own());
    return why === null ? home.address : refuse(why);
  }
  /** Which device at home this address means (R-732). `isNamed`: the owner has written its name, so it is looked up. */
  async deviceAt(url: URL, isNamed: boolean): Promise<HomeDevice | null> {
    if (this.#isPaused()) return null;
    const over = this.#deadline();
    const resolve = (host: string): Promise<string[]> =>
      until(over.signal, this.#net.resolve(host)).catch((): string[] => []);
    try {
      return await deviceAt(url, hostOf(url.hostname), {
        ...{ own: this.#net.own(), resolve: isNamed ? resolve : null },
      });
    } finally {
      over.end();
    }
  }

  /** False when neither the router nor the private network could say by which address the internet sees this home. */
  async knowsHome(): Promise<boolean> {
    return (await this.#homeLook().asked).isKnown;
  }

  /**
   * What is refused as the home's own address. After ten minutes it is asked for anew, and what was known counts meanwhile.
   * In another network nothing is known, so whoever comes waits, no longer than its own ten seconds (R-604).
   */
  async #homeFor(signal: AbortSignal): Promise<readonly OwnNetwork[]> {
    for (;;) {
      const look = this.#homeLook();
      if (look.counts !== null) return look.counts.networks;
      await until(signal, look.asked);
    }
  }

  #homeLook(): HomeLook {
    const now = this.#clock.now();
    const on = JSON.stringify(this.#net.own());
    const was = this.#home;
    if (was?.on === on && now - was.at < HOME_KEPT_MS) return was;
    const asked = this.#askHome(was?.asked ?? Promise.resolve(NOWHERE));
    const isSame = was?.on === on && now - was.at < HOME_COUNTS_MS;
    const look: HomeLook = { at: now, on, asked, counts: isSame ? was.counts : null };
    void asked.then((home) => (look.counts = home));
    this.#home = look;
    return look;
  }

  async #askHome(before: Promise<Home>): Promise<Home> {
    const asked = this.#net.home?.(this.#clock) ?? Promise.resolve([]);
    const all = await withDeadline(this.#clock, HOME_LOOK_MS, asked, late).catch((): string[] => []);
    const networks = all.map(alone);
    if (all.some(isOutside)) return { networks, isKnown: true };
    // One that is no longer answered for stays refused: nobody said that it is another's now.
    const older = (await before).networks.filter((n) => !all.includes(n.address));
    return { networks: [...older, ...networks], isKnown: false };
  }

  /** Closes every connection and stops those that are being made (rule 35). */
  closeAll(): void {
    this.#pauses += 1;
    for (const s of this.#open) s.destroy();
    this.#open.clear();
    for (const m of this.#making) m.abort();
    this.#machineNames.drop(paused());
  }

  /** One refused answer refuses the name: whoever answers for it chooses which one we would take. */
  async #checked(
    host: string,
    signal: AbortSignal,
    refuse: Refuse,
    client: Asker['client'],
  ): Promise<string[]> {
    // Whoever has waited asks again: this Mac may stand in another network by then.
    const near = async (): Promise<OwnNetwork[]> => {
      const home = reachesAll(client)
        ? await this.#homeFor(signal).catch(() => refuse('timeout', late()))
        : [];
      return [...this.#net.own(), ...home];
    };
    const named = refusedHost(host, await near());
    if (named !== null) return refuse(named);
    if (isIP(host) !== 0) return [host];
    const ask = (): Promise<string[]> => this.#net.resolve(host);
    const asked = ofMachine(client) ? this.#machineNames.run(signal, ask) : ask();
    const found = await until(signal, asked).catch((e: unknown) => {
      if (e instanceof XinuError && e.code === 'paused') return refuse('paused', e);
      if (signal.aborted) return refuse('timeout', late());
      return refuse('unknown_name', unreachable('the name of the site is not known'));
    });
    const addresses = [...new Set(found)];
    if (addresses.length === 0)
      return refuse('unknown_name', unreachable('the name of the site is not known'));
    const own = await near();
    for (const a of addresses) {
      const reason = refusedAddress(a, own);
      if (reason !== null) return refuse(reason);
    }
    return addresses.slice(0, MOST_ADDRESSES);
  }

  #dial(address: string, port: number, signal: AbortSignal, more: boolean): Promise<Socket> {
    const { promise, resolve, reject } = Promise.withResolvers<Socket>();
    if (signal.aborted) return Promise.reject(late());
    const s = this.#net.open(address, port);
    this.#open.add(s);
    s.once('close', () => this.#open.delete(s));
    const stop = (): void => void s.destroy(late());
    const timer = more ? this.#clock.setTimer(NEXT_MS, stop) : null;
    signal.addEventListener('abort', stop, { once: true });
    const done = (): void => {
      timer?.cancel();
      signal.removeEventListener('abort', stop);
      s.off('error', failed);
      s.off('close', failed);
    };
    const failed = (e?: unknown): void => {
      done();
      // The reason of the system names an address; the code of ours does not.
      s.on('error', () => undefined);
      reject(e instanceof XinuError ? e : unreachable('the site does not answer'));
    };
    s.once('error', failed);
    s.once('close', failed);
    s.once('connect', () => {
      done();
      resolve(s);
    });
    return promise;
  }

  async #dialLocal(address: string, port: number, signal: AbortSignal): Promise<Socket> {
    // Once it stands, the end of `signal` is no end of it, as with any other connection.
    const making = new AbortController();
    const stop = (): void => making.abort();
    if (signal.aborted) throw late();
    this.#making.add(making);
    signal.addEventListener('abort', stop, { once: true });
    try {
      const s = await this.#net.openLocal(address, port, making.signal);
      this.#open.add(s);
      s.once('close', () => this.#open.delete(s));
      making.signal.throwIfAborted();
      return s;
    } catch {
      throw signal.aborted ? late() : unreachable('the site does not answer');
    } finally {
      signal.removeEventListener('abort', stop);
      this.#making.delete(making);
    }
  }

  #counted(s: Socket, line: OpenLine): Socket {
    s.once('close', () => line.end({ bytesIn: s.bytesRead, bytesOut: s.bytesWritten }));
    return s;
  }

  #deadline(given?: AbortSignal): { signal: AbortSignal; why(): XinuError | null; end(): void } {
    const end = new AbortController();
    const timer = this.#clock.setTimer(CONNECT_MS, () => end.abort());
    const signal = given === undefined ? end.signal : AbortSignal.any([given, end.signal]);
    return {
      signal,
      why: () =>
        given?.aborted === true
          ? new XinuError('tool_failed', 'it was stopped')
          : end.signal.aborted
            ? late()
            : null,
      end: () => timer.cancel(),
    };
  }
}

/** This one address of IPv4. Of IPv6 `refusedAddress` takes in all that a home is given. */
const alone = (address: string): OwnNetwork => ({ address, prefix: isIP(address) === 6 ? 128 : 32 });

const paused = (): XinuError => new XinuError('paused', 'Xinu Bot is paused');
const late = (): XinuError => new XinuError('timeout', 'the site did not answer in time');
const unreachable = (message: string): XinuError => new XinuError('tool_failed', message);

function until<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = (): void => reject(late());
    // Somebody takes its fault also when nobody waits for it any more.
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
  });
}

const LOOPBACK = /^(?:localhost|::1|127(?:\.\d{1,3}){3})$/;
/** Exactly the host and port that were confirmed, on this Mac itself, and never for a page or for Chrome. */
function isLocalEndpoint(host: string, port: number, o: DialOpts): boolean {
  const e = o.localEndpoint;
  if (e === undefined || o.client === 'chrome' || o.client === 'fetch') return false;
  return LOOPBACK.test(host) && hostOf(e.host) === host && e.port === port;
}
