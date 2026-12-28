import { randomUUID } from 'node:crypto';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';

/** Why no answer came: it took too long, the asker went on, or the app was closed meanwhile. */
export type NoAnswer = 'late' | 'stopped' | 'left';

/** A stream that ends comes back within this time when only the network has changed. */
const BACK_MS = 5000;

interface Ask<T> {
  deviceId: string;
  done: (said: T | NoAnswer) => void;
}

/**
 * Questions to one device over its open stream, each answered by a request of that device. What it says goes to the one
 * who asked and nowhere else: into no table, no event and no log.
 */
export class DeviceAsks<T extends object> {
  readonly #clock: () => Clock;
  readonly #asks = new Map<string, Ask<T>>();

  constructor(clock: () => Clock) {
    this.#clock = clock;
  }

  ask(o: {
    deviceId: string;
    waitMs: number;
    signal: AbortSignal;
    tell: (askId: string) => void;
  }): Promise<T | NoAnswer> {
    if (o.signal.aborted) return Promise.resolve('stopped');
    const askId = randomUUID();
    return new Promise((resolve) => {
      const done = (said: T | NoAnswer): void => {
        if (!this.#asks.delete(askId)) return;
        timer.cancel();
        o.signal.removeEventListener('abort', stop);
        resolve(said);
      };
      const stop = (): void => {
        done('stopped');
      };
      const timer = this.#clock().setTimer(o.waitMs, () => {
        done('late');
      });
      o.signal.addEventListener('abort', stop);
      this.#asks.set(askId, { deviceId: o.deviceId, done });
      o.tell(askId);
    });
  }

  /** Only the device that was asked can answer, once, and while somebody still waits for it. */
  answer(deviceId: string, askId: string, said: T): void {
    const ask = this.#asks.get(askId);
    if (ask?.deviceId !== deviceId) throw new XinuError('not_found', 'nobody waits for this answer');
    ask.done(said);
  }

  /** The last stream of a device has ended. What was asked of it ends too, unless it is back in a moment. */
  left(deviceId: string, isBack: () => boolean): void {
    const open = [...this.#asks.values()].filter((a) => a.deviceId === deviceId);
    if (open.length === 0) return;
    this.#clock().setTimer(BACK_MS, () => {
      if (!isBack()) for (const ask of open) ask.done('left');
    });
  }

  close(): void {
    for (const ask of [...this.#asks.values()]) ask.done('stopped');
  }
}
