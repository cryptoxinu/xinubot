import type { Duplex } from 'node:stream';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import { linesOf } from '../lines.ts';
import { WaysOut } from '../local/ways-out.ts';
import { type Faces, whyNot } from './judge.ts';
import { send, type Sending } from './send.ts';
import { type FromNear, type Send, objectOf, toNear } from './wire.ts';

export interface NearOptions {
  /** To `xinud`. */
  stream: Duplex;
  /** From Xinu Host, which says the routers here and is asked for nothing. */
  host: Duplex;
  open: Sending['open'];
  port: number;
  faces: () => Faces;
  /** Whether a connection whose own end is at this address has left through this interface. */
  isFrom: (address: string, on: string) => boolean;
  clock: Clock;
  log: Logger;
}

/** What `xinu-near` does: it sends what `xinud` asks to one port of one device, one request after the other. */
export function nearProgram({ stream, host, open, port, faces, isFrom, clock, log }: NearOptions): void {
  const ways = new WaysOut();
  const say = (m: FromNear): void => {
    if (stream.writable) stream.write(`${JSON.stringify(m)}\n`);
  };
  let isReady = false;
  linesOf(host, (line) => {
    try {
      ways.hear(objectOf(line));
    } catch (e) {
      // What it said may have been another router.
      ways.forget();
      log.error('near.bad_word', e);
    }
    // Before the first word it would refuse every device. "Not known" is a word too.
    if (!isReady) say({ event: 'ready' });
    isReady = true;
  });
  host.once('close', () => ways.forget());

  const judge = (address: string, on: string): ReturnType<typeof whyNot> =>
    whyNot(address, { ways, faces: faces(), on });
  let last: Promise<void> = Promise.resolve();
  linesOf(stream, (line) => {
    let q: Send;
    try {
      q = toNear(line);
    } catch (e) {
      // `xinud` reads each line by the same rules before it says it.
      log.error('near.bad_line', e);
      return;
    }
    last = last.then(async () => say(await send(q, { open, port, whyNot: judge, isFrom, clock })));
  });
}
