import { EventEmitter, once } from 'node:events';
import { Socket } from 'node:net';
import { PassThrough } from 'node:stream';
import type { Sending } from './send.ts';

/** Descriptor 4 is a Node IPC channel. The socket and the question come on different channels, in either order. */
export function received(): { host: PassThrough; open: Sending['open'] } {
  const host = new PassThrough();
  const arrivals = new EventEmitter();
  let last = 0;
  let pending: { id: number; socket: Socket } | undefined;
  process.once('disconnect', () => {
    pending?.socket.destroy();
    host.destroy();
  });
  process.on('message', (message: unknown, handle: unknown) => {
    if (handle === undefined || handle === null) {
      host.write(`${JSON.stringify(message)}\n`);
      return;
    }
    if (!(handle instanceof Socket)) throw new Error('expected a device connection');
    const id = typeof message === 'object' && message !== null && 'id' in message ? message.id : null;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= (pending?.id ?? last)) {
      handle.destroy();
      return;
    }
    // A connection may end before the question arrives. Its owner still has to hear why nothing went out.
    handle.on('error', () => handle.destroy());
    pending?.socket.destroy();
    pending = { id, socket: handle };
    arrivals.emit('came');
  });
  const open: Sending['open'] = async ({ id }, signal) => {
    if (id <= last) throw new Error('the request is over');
    last = id - 1;
    if (pending !== undefined && pending.id < id) {
      pending.socket.destroy();
      pending = undefined;
    }
    try {
      if (pending === undefined) await once(arrivals, 'came', { signal });
      const take = pending;
      if (take?.id !== id) throw new Error('another request');
      pending = undefined;
      return take.socket;
    } finally {
      last = id;
    }
  };
  return { host, open };
}
