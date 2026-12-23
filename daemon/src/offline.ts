import { Server, Socket } from 'node:net';
import { XinuError } from './errors.ts';

const refuse = (): never => {
  throw new XinuError('conflict', 'no network while the modules are wired');
};

/** Runs synchronous work in which opening a connection or a port throws. */
export function withoutNetwork<T>(fn: () => T): T {
  const places = [
    [Socket.prototype, 'connect'],
    [Server.prototype, 'listen'],
    [globalThis, 'fetch'],
  ] as const;
  const before = places.map(([owner, name]) => Object.getOwnPropertyDescriptor(owner, name));
  for (const [owner, name] of places) {
    Object.defineProperty(owner, name, { value: refuse, configurable: true, writable: true });
  }
  try {
    return fn();
  } finally {
    for (const [i, [owner, name]] of places.entries()) Object.defineProperty(owner, name, before[i] ?? {});
  }
}
