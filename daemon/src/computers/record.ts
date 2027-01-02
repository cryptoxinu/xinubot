import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import { Registry } from '../registry.ts';
import type { ComputerId, InputEvent, OwnerTarget } from './types.ts';

/** One act of the owner's in a take that is recorded (R-385). `text` is never that of a secret field. */
export interface OwnerAct {
  takeId: string;
  n: number;
  origin: string;
  path: string;
  role: string;
  label: string;
  kind: 'press' | 'type' | 'choose' | 'key' | 'open';
  text?: string;
}
export interface TakeRecorder {
  begin(t: { takeId: string; computer: ComputerId; space: string; at: string }): void;
  act(a: OwnerAct): void;
  end(takeId: string, why: 'stop' | 'hand_back' | 'lost'): void;
}
const recorders = new Registry<'one', TakeRecorder>('recorder of a take');
/** In `wire`. There is one at most. */
export function registerRecorder(r: TakeRecorder): void {
  recorders.add('one', r);
}

type Field = Pick<OwnerAct, 'origin' | 'path' | 'role' | 'label'>;
const nameOf = (f: Field): string => JSON.stringify([f.origin, f.path, f.role, f.label]);

/**
 * Hands each act that was carried out to who records them, in order, and keeps none. Of a field for a secret, a frame of
 * another site and another tab it hands over the kind and the site alone.
 */
export class Recording {
  readonly #o: RecordingParts;
  #on: { takeId: string; at: string } | null = null;
  #n = 0;
  /** What is being typed into one field: one act, however many events bring it. */
  #typed: (Field & { text: string }) | null = null;

  constructor(o: RecordingParts) {
    this.#o = o;
  }

  get isOn(): boolean {
    return this.#on !== null;
  }
  mustBeThere(): void {
    if (recorders.get('one') === undefined)
      throw new XinuError('unsupported', 'nothing here can record steps yet');
  }
  begin({ takeId, at }: { takeId: string; at: string }): void {
    this.#on = { takeId, at };
    this.#n = 0;
    this.#typed = null;
    this.#tell((r) => r.begin({ takeId, at, computer: this.#o.computer, space: this.#o.space() }));
  }
  end(why: 'stop' | 'hand_back' | 'lost'): void {
    if (this.#on === null) return;
    this.#flush();
    const { takeId } = this.#on;
    this.#on = null;
    this.#tell((r) => r.end(takeId, why));
  }

  /** Before the event, since the page can be another one after it. */
  async targetOf(e: InputEvent): Promise<OwnerTarget | null> {
    if (this.#on === null || !isAct(e)) return null;
    try {
      return await this.#o.target(this.#on.at, e);
    } catch (x) {
      this.#o.log().error('computers.target', x);
      return null;
    }
  }
  applied(e: InputEvent, t: OwnerTarget | null): void {
    if (this.#on === null || !isAct(e)) return;
    // What could not be named may be anything, so not even its site is told.
    const { origin = '', secret = true, otherTab = true } = t ?? {};
    const isPlain = t !== null && !secret && !otherTab && origin === this.#o.shown();
    const field: Field = isPlain
      ? { origin, path: t.path, role: t.role, label: t.label }
      : { origin, path: '', role: '', label: '' };
    if (e.kind === 'text') {
      if (!isPlain) return this.#hand({ ...field, kind: 'type' });
      if (this.#typed !== null && nameOf(this.#typed) === nameOf(field)) this.#typed.text += e.text;
      else {
        this.#flush();
        this.#typed = { ...field, text: e.text };
      }
      return;
    }
    if (e.kind === 'key') return this.#hand({ ...field, kind: 'key', ...(isPlain ? { text: e.code } : {}) });
    this.#hand({ ...field, kind: 'press' });
  }

  #flush(): void {
    const typed = this.#typed;
    this.#typed = null;
    if (typed !== null) this.#give({ ...typed, kind: 'type' });
  }
  #hand(a: Omit<OwnerAct, 'takeId' | 'n'>): void {
    this.#flush();
    this.#give(a);
  }
  #give(a: Omit<OwnerAct, 'takeId' | 'n'>): void {
    const { takeId } = this.#on ?? {};
    if (takeId === undefined) return;
    this.#n += 1;
    const n = this.#n;
    this.#tell((r) => r.act({ takeId, n, ...a }));
  }
  /** Whatever goes wrong there is no reason to end the take, and its error may hold what was typed. */
  #tell(fn: (r: TakeRecorder) => void): void {
    const r = recorders.get('one');
    if (r === undefined) return;
    try {
      fn(r);
    } catch {
      this.#o.log().info('computers.recorder', { failed: true });
    }
  }
}
interface RecordingParts {
  computer: ComputerId;
  space: () => string;
  log: () => Logger;
  /** `at`: the tab in which the recording began. */
  target: (at: string, e: InputEvent) => Promise<OwnerTarget | null>;
  /** The site of the page itself, as code has read it. A frame inside it can be of another one. */
  shown: () => string | undefined;
}

/** Of a press the lifting of the finger, of a key the pressing: one act each. What only moves the page is none. */
const isAct = (e: InputEvent): boolean =>
  e.kind === 'text' || (e.kind === 'key' && e.down) || (e.kind === 'pointer' && e.phase === 'up');
