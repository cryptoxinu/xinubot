import type { MacFileAnswer, MacFileRequest } from '@xinu/proto';
import type { Clock } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import { DeviceAsks, type NoAnswer } from './device-asks.ts';
import type { Macs } from './push/macs.ts';

type Tell = (id: string, request: MacFileRequest, live: () => boolean) => void | (() => void);

/** The signed stream is also used when no window is open. Nothing goes through the event log. */
export class MacFileLine {
  readonly #asks: DeviceAsks<MacFileAnswer>;
  readonly #tell: Tell;
  readonly #back = new Set<(id: string) => void>();
  #notices?: Macs;

  notices(macs: Macs): void {
    this.#notices = macs;
    macs.onOpen = (id) => this.opened(id);
  }
  listening(id: string): boolean {
    return this.#notices?.isOpen(id) === true;
  }

  constructor(clock: Clock, tell: Tell) {
    this.#asks = new DeviceAsks(() => clock);
    this.#tell = tell;
  }

  mount(): void {
    mount<RouteInput<MacFileAnswer>, object>('POST /files/answers', {
      handle: (_, { body }, c) => {
        this.#asks.answer(c.deviceId, body.askId, body);
        return { status: 200, response: {} };
      },
    });
  }

  ask(
    deviceId: string,
    question: Omit<MacFileRequest, 'askId'>,
    signal: AbortSignal,
    check: () => void,
  ): Promise<MacFileAnswer | NoAnswer> {
    return this.#asks.ask({
      deviceId,
      signal,
      check,
      waitMs: question.what === 'send' ? 100_000 : 3900,
      tell: (askId, live) => {
        const payload = { ...question, askId };
        if (this.listening(deviceId) && live()) return this.#notices?.files(deviceId, payload);
        return this.#tell(deviceId, payload, live);
      },
    });
  }

  onBack(fn: (id: string) => void): void {
    this.#back.add(fn);
  }
  opened(id: string): void {
    for (const f of this.#back) f(id);
  }
  left(id: string, back: () => boolean): void {
    this.#asks.left(id, () => back() || this.listening(id));
  }
  close(): void {
    this.#asks.close();
  }
}

declare module '../host.ts' {
  interface PortMap {
    macFileLine: MacFileLine;
  }
}
