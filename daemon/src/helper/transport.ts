import { fstatSync } from 'node:fs';
import { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { XinuError } from '../errors.ts';

/** Why a channel ended: the other side went away, it sent what is not allowed, or it speaks another version. */
export type CloseReason = 'exit' | 'rejected' | 'version';

/** How the daemon reaches Xinu Host. Spike E6 may ask for another one; everything else stays as it is. */
export interface HelperTransport {
  open(): Promise<Duplex>;
  onClose(fn: (why: CloseReason) => void): void;
  /** Ends the channel. The listeners hear the first reason only. */
  close(why: CloseReason): void;
}

/** Xinu Host leaves one end of an anonymous socket pair here when it starts the daemon. */
export const CHANNEL_FD = 3;

/** A transport over a stream that is there already. */
export function streamTransport(open: () => Duplex): HelperTransport {
  const listeners: ((why: CloseReason) => void)[] = [];
  let stream: Duplex | null = null;
  let reason: CloseReason | null = null;
  const close = (why: CloseReason): void => {
    if (reason !== null) return;
    reason = why;
    stream?.destroy();
    for (const fn of listeners) fn(why);
  };
  return {
    open() {
      stream = open();
      stream.once('close', () => close('exit'));
      stream.once('end', () => close('exit'));
      stream.on('error', () => close('exit'));
      return Promise.resolve(stream);
    },
    onClose: (fn) => void listeners.push(fn),
    close,
  };
}

/** The end that Xinu Host handed over. There is no other way to start: without it the daemon stops (R-101, step 2). */
export function inheritedTransport(fd = CHANNEL_FD): HelperTransport {
  return streamTransport(() => {
    let there = false;
    try {
      there = fstatSync(fd).isSocket();
    } catch {
      // No such descriptor.
    }
    if (!there) throw new XinuError('permission_missing', 'only Xinu Host starts this program');
    return new Socket({ fd, readable: true, writable: true });
  });
}
