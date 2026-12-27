import type { ComputerStep } from '@xinu/proto';
import type { Clock } from '../ports.ts';

export const STEPS = 20;
export const PICTURE_BYTES = 30_000;

interface Step extends ComputerStep {
  picture: Uint8Array | null;
}

/** "Last steps": what the bot did in one computer, in memory alone (rule 10). */
export class Steps {
  readonly #clock: Clock;
  #n = 0;
  #all: Step[] = [];
  /** The run and the line of the step that is under way, so that a line that is said again is no second step. */
  #now: { runId: string; label: string; step: Step } | null = null;
  readonly #still: () => Promise<Uint8Array | null>;

  /** `still`: the computer as it is now, small, when somebody looks at it; null otherwise. */
  constructor(o: { clock: Clock; still: () => Promise<Uint8Array | null> }) {
    this.#clock = o.clock;
    this.#still = o.still;
  }

  /** Which picture goes with a step is seen when it is over: what the bot has done, and not what it was about to do. */
  line(runId: string, label: string | null): void {
    const before = this.#now;
    if (before?.runId === runId && before.label === label) return;
    this.#now = null;
    if (before !== null) void this.#picture(before.step);
    if (label === null) return;
    this.#n += 1;
    const step: Step = { n: this.#n, at: this.#clock.now(), label: label.slice(0, 160), picture: null };
    this.#all = [...this.#all, step].slice(-STEPS);
    this.#now = { runId, label, step };
  }
  async #picture(step: Step): Promise<void> {
    const data = await this.#still().catch(() => null);
    // It may have been emptied meanwhile, and what is not on the list any more is kept by nobody.
    if (data !== null && data.byteLength <= PICTURE_BYTES && this.#all.includes(step)) step.picture = data;
  }

  list(): { steps: ComputerStep[]; pictures: { n: number; data: Uint8Array }[] } {
    return {
      steps: this.#all.map(({ n, at, label }) => ({ n, at, label })),
      pictures: this.#all.flatMap(({ n, picture }) => (picture === null ? [] : [{ n, data: picture }])),
    };
  }
  clear(): void {
    this.#all = [];
    this.#now = null;
  }
}
