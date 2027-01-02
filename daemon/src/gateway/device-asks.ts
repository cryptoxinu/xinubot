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
  reconnect?: { cancel(): void };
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
    check?: (() => void) | undefined;
    /** A stream can keep a question until it is writable. Return a way to withdraw queued copies. */
    tell: (askId: string, canSend: () => boolean) => void | (() => void);
  }): Promise<T | NoAnswer> {
    if (o.signal.aborted) return Promise.resolve('stopped');
    const askId = randomUUID();
    return new Promise((resolve, reject) => {
      let withdraw: void | (() => void);
      const finish = (): boolean => {
        if (!this.#asks.delete(askId)) return false;
        timer.cancel();
        ask.reconnect?.cancel();
        o.signal.removeEventListener('abort', stop);
        withdraw?.();
        return true;
      };
      const done = (said: T | NoAnswer): void => {
        if (finish()) resolve(said);
      };
      const fail = (error: unknown): void => {
        if (finish()) reject(error instanceof Error ? error : new Error('could not send the question'));
      };
      const canSend = (): boolean => {
        if (!this.#asks.has(askId)) return false;
        try {
          o.check?.();
          return true;
        } catch (error) {
          fail(error);
          return false;
        }
      };
      const stop = (): void => {
        done('stopped');
      };
      const timer = this.#clock().setTimer(o.waitMs, () => {
        done('late');
      });
      o.signal.addEventListener('abort', stop);
      const ask: Ask<T> = { deviceId: o.deviceId, done };
      this.#asks.set(askId, ask);
      try {
        withdraw = o.tell(askId, canSend);
        // An immediate send can have ended the question inside tell.
        if (!this.#asks.has(askId)) withdraw?.();
      } catch (error) {
        fail(error);
      }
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
    for (const ask of this.#asks.values()) {
      if (ask.deviceId !== deviceId) continue;
      ask.reconnect?.cancel();
      ask.reconnect = this.#clock().setTimer(BACK_MS, () => {
        delete ask.reconnect;
        if (!isBack()) ask.done('left');
      });
    }
  }

  close(): void {
    for (const ask of [...this.#asks.values()]) ask.done('stopped');
  }
}
