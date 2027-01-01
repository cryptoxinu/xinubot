import type { Clock } from '../../ports.ts';
import type { Media, Speaks } from './carrier.ts';
import type { Wire } from './wire.ts';

/** A connection has to say whose sound it brings, and a call that waits for its sound gets it, within this time. */
const SAYS_MS = 10_000;
/** What waits for a slow connection: more than any sentence. */
const MOST_WAITING = 8 * 1024 * 1024;

interface Parts {
  clock: Clock;
  /** False: nobody here knows this call. */
  joins(id: string, media: Media): boolean;
}

/** The connections on which a phone service brings the sound of calls, each led to the call that it belongs to. */
export class LineSounds {
  readonly #speaks: Speaks;
  readonly #p: Parts;
  readonly #open = new Map<string, Wire>();
  /** Sound that came before the service had told us the name of its call. */
  readonly #early = new Map<string, { media: Media; late: { cancel(): void } }>();
  readonly #wires = new Set<Wire>();

  constructor(speaks: Speaks, p: Parts) {
    this.#speaks = speaks;
    this.#p = p;
  }

  enters(wire: Wire): void {
    const { clock } = this.#p;
    const [hears, sounds] = [this.#speaks.hears(), this.#speaks.sound()];
    const on: { sound(pcm: Uint8Array): void; mark(name: string): void; key(): void } = {
      sound: () => undefined,
      mark: () => undefined,
      key: () => undefined,
    };
    const enders: (() => void)[] = [];
    let call: string | null = null;
    const late = clock.setTimer(SAYS_MS, () => {
      if (call === null) wire.close();
    });
    this.#wires.add(wire);
    wire.onClose(() => {
      late.cancel();
      this.#wires.delete(wire);
      if (call !== null && this.#open.get(call) === wire) this.#open.delete(call);
      for (const end of enders.splice(0)) end();
    });
    const send = (message: string): void => {
      if (wire.waiting() <= MOST_WAITING) wire.send(message);
    };
    const media: Media = {
      onSound: (fn) => void (on.sound = fn),
      onMark: (fn) => void (on.mark = fn),
      onKey: (fn) => void (on.key = fn),
      onEnd: (fn) => void enders.push(fn),
      play: (pcm) => send(sounds(pcm)),
      mark: (name) => send(this.#speaks.mark(name)),
      clear: () => send(this.#speaks.clear),
    };
    wire.onMessage((text) => {
      const m = this.#speaks.read(text);
      if (m === null) return;
      switch (m.is) {
        case 'begin':
          if (call !== null) return;
          call = m.call;
          this.#open.get(call)?.close();
          this.#open.set(call, wire);
          if (!this.#p.joins(call, media)) this.#waits(call, media, wire);
          return;
        case 'sound':
          return on.sound(hears(m.pcm));
        case 'mark':
          return on.mark(m.name);
        case 'key':
          return on.key();
        case 'end':
          return wire.close();
      }
    });
  }
  #waits(call: string, media: Media, wire: Wire): void {
    this.#forget(call);
    const late = this.#p.clock.setTimer(SAYS_MS, () => {
      this.#early.delete(call);
      wire.close();
    });
    this.#early.set(call, { media, late });
  }
  /** The name of a call is known now. */
  waitsFor(call: string): void {
    const early = this.#early.get(call);
    this.#forget(call);
    if (early !== undefined) this.#p.joins(call, early.media);
  }
  ends(call: string): void {
    this.#forget(call);
    this.#open.get(call)?.close();
  }
  #forget(call: string): void {
    this.#early.get(call)?.late.cancel();
    this.#early.delete(call);
  }
  /** This process ends. */
  stop(): void {
    for (const call of [...this.#early.keys()]) this.#forget(call);
    for (const wire of [...this.#wires]) wire.close();
  }
}
