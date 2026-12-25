import { Socket } from 'node:net';

const LOOPBACK = /^(?:127(?:\.\d+){3}|::1|localhost)$/;
const real = Object.getOwnPropertyDescriptor(Socket.prototype, 'connect')?.value as (
  this: Socket,
  ...args: unknown[]
) => Socket;

/** What was refused, so that a test can show that nothing tried. */
export const strays: string[] = [];
/** The one host that a run which the owner starts may reach as well. No test puts anything in it. */
export const allowed = new Set<string>();

/**
 * Loaded with the fake internet: in this process nothing but this Mac can be reached, whatever the code under test does.
 * A request that does not take the guarded way fails here and never leaves.
 */
Object.defineProperty(Socket.prototype, 'connect', {
  ...{ configurable: true, writable: true },
  value(this: Socket, ...args: unknown[]): Socket {
    const [first] = args;
    const o = (Array.isArray(first) ? first[0] : first) as { host?: string; path?: string } | string | number;
    const host =
      typeof o === 'number'
        ? typeof args[1] === 'string'
          ? args[1]
          : 'localhost'
        : typeof o === 'string'
          ? null
          : o.path != null
            ? null
            : (o.host ?? 'localhost');
    if (host === null || LOOPBACK.test(host) || allowed.has(host)) return real.apply(this, args);
    strays.push(host);
    throw new Error(`a test tried to reach ${host}`);
  },
});
