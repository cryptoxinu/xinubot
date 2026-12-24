import { createInterface } from 'node:readline';
import {
  type FromHouse,
  type HouseEvent,
  type HouseFault,
  type HouseOp,
  type Requests,
  fromHouse,
} from '@xinu/proto/house';
import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Channel } from './ports.ts';

/** What `xinu-house` answered when it could not do a thing. The words for the owner are made from `why`. */
export class HouseFaultError extends XinuError {
  readonly why: HouseFault['why'];
  constructor(fault: HouseFault) {
    super(fault.code, 'the house did not do it');
    this.why = fault.why;
  }
}

/** `xinud`'s end of the channel. One request has one answer; an ended channel fails all that wait. */
export class HouseClient {
  readonly #channel: Channel;
  readonly #clock: Clock;
  readonly #waiting = new Map<number, { resolve: (v: never) => void; reject: (e: Error) => void }>();
  #next = 1;
  #hasEnded = false;

  constructor(o: {
    channel: Channel;
    clock: Clock;
    log: Logger;
    onEvent: (e: HouseEvent | { event: 'ready' }) => void;
    onEnd: () => void;
  }) {
    this.#channel = o.channel;
    this.#clock = o.clock;
    const lines = createInterface({ input: o.channel.stream, crlfDelay: Infinity });
    lines.on('line', (line) => {
      if (this.#hasEnded) return;
      let m: FromHouse;
      try {
        m = fromHouse(line);
      } catch (e) {
        o.log.error('house.bad_answer', e);
        return;
      }
      if ('event' in m) o.onEvent(m);
      else this.#answered(m);
    });
    o.channel.stream.on('error', () => undefined);
    o.channel.onEnd(() => {
      if (this.#hasEnded) return;
      this.end();
      o.onEnd();
    });
  }

  #answered(m: Extract<FromHouse, { id: number }>): void {
    const waiting = this.#waiting.get(m.id);
    this.#waiting.delete(m.id);
    if ('fault' in m) waiting?.reject(new HouseFaultError(m.fault));
    else waiting?.resolve(m.ok as never);
  }

  /** The deadline is the caller's; the program has its own for the devices, which is a little shorter. */
  ask<O extends HouseOp>(op: O, params: Requests[O]['params'], ms: number): Promise<Requests[O]['result']> {
    if (this.#hasEnded || !this.#channel.stream.writable) return Promise.reject(away());
    const id = this.#next++;
    const answer = new Promise<Requests[O]['result']>((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject });
      this.#channel.stream.write(`${JSON.stringify({ ...params, id, op })}\n`);
    });
    return withDeadline(this.#clock, ms, answer, () => {
      this.#waiting.delete(id);
      return new XinuError('house_no_answer', 'the house did not answer in time');
    });
  }

  /** Nothing is asked or heard any more. What waits fails now: nothing is held back for later (rule 3). */
  end(): void {
    this.#hasEnded = true;
    for (const { reject } of this.#waiting.values()) reject(away());
    this.#waiting.clear();
  }
}
const away = (): XinuError => new XinuError('house_away', 'the program of the house is not running');
