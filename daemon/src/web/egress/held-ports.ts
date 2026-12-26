import { type AddressInfo, type Server, type Socket, createServer } from 'node:net';
import { systemClock } from '../../clock.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import { stands } from './own-line.ts';

/** The numbers that a Mac gives to a caller that asks for none, in turn (`net.inet.ip.portrange`). */
const [FIRST, LAST] = [49_152, 65_535];
/** One number in so many is asked for, and where one hangs, all around it. A narrower range can be missed. */
const STEP = 32;
/** So many at one door. A Mac lets 128 callers wait at one, and more would seem to hang. */
const AT_ONE_DOOR = 64;
/** When more than this hang, it is no range that is blocked: this computer answers nobody just now. */
const MOST = 1_024;
export const LOOK_AGAIN_MS = 10 * 60_000;
const HOSTS = ['127.0.0.1', '::1'];

/** Whether a connection from this number stood, hung, or could not be tried since somebody has the number. */
type State = 'stands' | 'hangs' | 'taken';

interface HeldPortsParts {
  log: Pick<Logger, 'info' | 'error'>;
  /** Never held: somebody else on this computer listens there now and then. */
  free: readonly number[];
  clock?: Clock;
}

/**
 * Some Macs block a range of local ports for a while: a connection between two programs of the Mac hangs when the system
 * gives the caller one of those. Chrome, commands and local servers leave their number to the system, and none of them
 * can be told another. So the daemon listens on each number that hangs: the system never gives one to a caller that
 * somebody has. Nobody is sent anything there. What is held stays held until the daemon ends.
 */
export class HeldPorts {
  readonly #log: HeldPortsParts['log'];
  readonly #free: ReadonlySet<number>;
  readonly #clock: Clock;
  readonly #blocked = new Set<number>();
  readonly #held = new Map<string, Server>();
  #first: Promise<void> | null = null;
  #looking = false;
  #began = 0;
  readonly #end = new AbortController();

  constructor(o: HeldPortsParts) {
    this.#log = o.log;
    this.#free = new Set(o.free);
    this.#clock = o.clock ?? systemClock;
  }

  /**
   * To be called whenever somebody uses the way. Resolves after the first look: at once where nothing is blocked, else
   * after some seconds. Later looks go on beside the work. It never fails.
   */
  ready(): Promise<void> {
    const { signal } = this.#end;
    if (signal.aborted) return Promise.resolve();
    const now = this.#clock.elapsed();
    if (this.#first !== null && (this.#looking || now - this.#began < LOOK_AGAIN_MS)) return this.#first;
    [this.#began, this.#looking] = [now, true];
    const look = this.#look(signal)
      .catch((e: unknown) => (signal.aborted ? undefined : this.#log.error('egress.ports', e)))
      .finally(() => (this.#looking = false));
    return (this.#first ??= look);
  }

  stop(): void {
    this.#end.abort();
    for (const server of this.#held.values()) server.close();
    this.#held.clear();
  }

  async #look(signal: AbortSignal): Promise<void> {
    const found = (await hanging(signal)).filter((n) => !this.#free.has(n) && !this.#blocked.has(n));
    const held = this.#blocked.size + found.length <= MOST;
    if (held) for (const n of found) this.#blocked.add(n);
    // Also those that somebody had the last time.
    await Promise.all([...this.#blocked].flatMap((n) => HOSTS.map((host) => this.#hold(host, n))));
    if (found.length > 0) this.#log.info('egress.ports', { hang: found.length, held });
  }

  async #hold(host: string, n: number): Promise<void> {
    const key = `${host} ${n}`;
    if (this.#end.signal.aborted || this.#held.has(key)) return;
    // It fails when somebody has the number, who then keeps it from the others.
    const server = await door(host, n, (s) => s.resetAndDestroy()).catch(() => null);
    if (server === null) return;
    if (this.#end.signal.aborted) server.close();
    else this.#held.set(key, server);
  }
}

/** The numbers from which a connection hangs, each tried twice, with those among them that somebody has. */
async function hanging(signal: AbortSignal): Promise<number[]> {
  const seen = new Map<number, State>();
  const ask = async (numbers: number[]): Promise<void> => {
    for (const [n, state] of await tried(numbers, signal)) seen.set(n, state);
    signal.throwIfAborted();
  };
  await ask(Array.from({ length: Math.ceil((LAST + 1 - FIRST) / STEP) }, (_, i) => FIRST + i * STEP));
  const near = around(seen);
  if (near.length > MOST) return near;
  await ask(near);
  await ask(near.filter((n) => seen.get(n) === 'hangs'));
  return around(seen);
}

/** All numbers between two that stand, where at least one hangs. */
function around(seen: ReadonlyMap<number, State>): number[] {
  const all: number[] = [];
  let [from, hangs] = [FIRST, false];
  const known = [...seen].sort(([a], [b]) => a - b);
  for (const [n, state] of [...known, [LAST + 1, 'stands'] as const]) {
    if (state === 'hangs') hangs = true;
    if (state !== 'stands') continue;
    if (hangs) for (let x = from; x < n; x++) all.push(x);
    [from, hangs] = [n + 1, false];
  }
  return all;
}

/** A connection from each of these numbers to a door of our own, closed at once. */
async function tried(numbers: number[], signal: AbortSignal): Promise<[number, State][]> {
  const parts = Array.from({ length: Math.ceil(numbers.length / AT_ONE_DOOR) }, (_, i) =>
    numbers.slice(i * AT_ONE_DOOR, (i + 1) * AT_ONE_DOOR),
  );
  const host = '127.0.0.1';
  const states = parts.map(async (part) => {
    const server = await door(host, 0, (s) => s.resume());
    const { port } = server.address() as AddressInfo;
    const one = async (n: number): Promise<[number, State]> => {
      // From the number of the door itself the connection would come up with itself.
      if (n === port) return [n, 'taken'];
      try {
        const s = await stands({ host, port, localAddress: host, localPort: n, signal });
        // With a reset, so that the number is free again at once.
        s.resetAndDestroy();
        return [n, 'stands'];
      } catch (e) {
        return [n, (e as NodeJS.ErrnoException).code === 'ETIMEDOUT' ? 'hangs' : 'taken'];
      }
    };
    return Promise.all(part.map(one)).finally(() => server.close());
  });
  return (await Promise.all(states)).flat();
}

/** Listens on this computer alone. It keeps no process alive. */
function door(host: string, port: number, met: (s: Socket) => void): Promise<Server> {
  const { promise, resolve, reject } = Promise.withResolvers<Server>();
  const server = createServer((s) => {
    s.on('error', () => undefined);
    met(s);
  });
  // It stays on, since a failure after the start has nobody else to hear of it.
  server.on('error', reject);
  server.listen({ host, port }, () => resolve(server.unref()));
  return promise;
}
