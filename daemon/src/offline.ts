import { Server, Socket } from 'node:net';
import { XinuError } from './errors.ts';

const refuse = (): never => {
  throw new XinuError('conflict', 'no network before the daemon serves');
};

/** Makes opening a connection or a port throw, until the function it gives is called. */
function cutOff(): () => void {
  const places = [
    [Socket.prototype, 'connect'],
    [Server.prototype, 'listen'],
    [globalThis, 'fetch'],
  ] as const;
  const before = places.map(([owner, name]) => Object.getOwnPropertyDescriptor(owner, name));
  for (const [owner, name] of places) {
    Object.defineProperty(owner, name, { value: refuse, configurable: true, writable: true });
  }
  return () => {
    for (const [i, [owner, name]] of places.entries()) Object.defineProperty(owner, name, before[i] ?? {});
  };
}

/** Runs synchronous work without the network. */
export function withoutNetwork<T>(fn: () => T): T {
  const restore = cutOff();
  try {
    return fn();
  } finally {
    restore();
  }
}

/** The same for work that takes time. It holds for the whole process, so nothing else may need the network meanwhile. */
export async function withoutNetworkUntil<T>(fn: () => Promise<T>): Promise<T> {
  const restore = cutOff();
  try {
    return await fn();
  } finally {
    restore();
  }
}
