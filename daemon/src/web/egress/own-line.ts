import { randomInt } from 'node:crypto';
import { type Socket, type TcpNetConnectOpts, connect } from 'node:net';
import { othersFirst, systemClock } from '../../clock.ts';
import type { Clock } from '../../ports.ts';

/**
 * The numbers we give the caller's side ourselves. A Mac gives out higher ones by itself, and some Macs block a range of
 * those for a while: a connection that got one of them hangs, and the next one gets its neighbour.
 */
export const [FIRST_OWN, LAST_OWN] = [20_000, 49_151];
/** On this computer a connection stands at once, or not at all. */
export const TRY_MS = 1_000;
const TRIES = 4;
/** The number is taken, or a connection from it to the same place ended just now, or nothing came of it. Another can work. */
const AGAIN = new Set(['EADDRINUSE', 'EADDRNOTAVAIL', 'ETIMEDOUT']);

/** What touches the network and the time. Tests put their own in its place. */
interface LineParts {
  open(o: TcpNetConnectOpts): Socket;
  clock: Clock;
  number(): number;
}
const real: LineParts = {
  open: (o) => connect(o),
  clock: systemClock,
  number: () => randomInt(FIRST_OWN, LAST_OWN + 1),
};

/**
 * A connection to a program on this computer, from a number of our own. A new try begins only when none stands, and
 * nothing has been sent on any, so nothing goes out twice. `signal` ends the connection also once it stands.
 */
export async function ownLine(
  host: string,
  port: number,
  signal: AbortSignal,
  parts: Partial<LineParts> = {},
): Promise<Socket> {
  const p = { ...real, ...parts };
  let [address = host, ...others] = host === 'localhost' ? ['127.0.0.1', '::1'] : [host];
  // From the number of the server itself, with nobody there, a connection would come up with itself.
  const used = new Set([port]);
  const another = (): number => {
    let n = p.number();
    while (used.has(n)) n = p.number();
    used.add(n);
    return n;
  };
  let nobody: unknown = null;
  for (let n = 1; ; n++) {
    signal.throwIfAborted();
    const localAddress = address.includes(':') ? '::1' : '127.0.0.1';
    try {
      return await stands({ host: address, port, localAddress, localPort: another(), signal }, p);
    } catch (e) {
      const { code = '' } = e as NodeJS.ErrnoException;
      if (n < TRIES && AGAIN.has(code)) continue;
      const [next, ...rest] = others;
      if (n === TRIES || code !== 'ECONNREFUSED' || next === undefined) throw nobody ?? e;
      nobody = e;
      [address, others] = [next, rest];
    }
  }
}

/** One try. It fails with `ETIMEDOUT` when nothing came of it in time. */
export function stands(
  o: TcpNetConnectOpts & { host: string },
  p: Pick<LineParts, 'open' | 'clock'> = real,
): Promise<Socket> {
  const { promise, resolve, reject } = Promise.withResolvers<Socket>();
  const s = p.open(o);
  // It stays on, since an end after this function has nobody else to hear of it.
  s.on('error', reject);
  s.once('connect', () => resolve(s));
  const giveUp = (): void => {
    if (s.connecting) s.destroy(silent(o));
  };
  // After long work of this process the time is over before anybody looked whether the connection stands.
  const timer = p.clock.setTimer(TRY_MS, () => void othersFirst().then(giveUp));
  return promise.finally(() => timer.cancel());
}

/** The error of the system for this, only sooner. */
const silent = ({ host: address, port }: { host: string; port: number }): Error =>
  Object.assign(new Error(`connect ETIMEDOUT ${address}:${port}`), {
    ...{ code: 'ETIMEDOUT', syscall: 'connect', address, port },
  });
