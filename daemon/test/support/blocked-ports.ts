import { Socket } from 'node:net';
import type { TestContext } from 'node:test';

type Connect = (this: Socket, ...args: unknown[]) => Socket;
const LOOPBACK = /^(?:127(?:\.\d+){3}|::1|localhost)$/;

export interface Blocked {
  /** The number that the caller's side of each connection to this computer asked for. Null: the system was to give one. */
  readonly asked: (number | null)[];
  /** The connections that nothing came of. */
  readonly hung: Socket[];
}

/**
 * A computer on which some connections to itself hang, by the number of the caller's side. Unless `hangs` says other
 * ones, those hang that leave the number to the system, as when each that it gives is blocked. It is also told how many
 * hang already.
 */
export function blockedPorts(
  t: TestContext,
  hangs: (n: number | null, already: number) => boolean = (n) => n === null,
): Blocked {
  const found: Blocked = { asked: [], hung: [] };
  const before = Object.getOwnPropertyDescriptor(Socket.prototype, 'connect') ?? {};
  const real = before.value as Connect;
  Object.defineProperty(Socket.prototype, 'connect', {
    ...{ configurable: true, writable: true },
    value(this: Socket, ...args: unknown[]): Socket {
      const [first] = args;
      const o = (Array.isArray(first) ? first[0] : first) as {
        host?: string;
        path?: string;
        localPort?: number;
      };
      if (o.path != null || !LOOPBACK.test(o.host ?? 'localhost')) return real.apply(this, args);
      const n = o.localPort ?? null;
      found.asked.push(n);
      if (!hangs(n, found.hung.length)) return real.apply(this, args);
      found.hung.push(this);
      return Object.assign(this, { connecting: true });
    },
  });
  t.after(() => void Object.defineProperty(Socket.prototype, 'connect', before));
  return found;
}
