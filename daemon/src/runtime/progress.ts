import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';

/** The longest silence while something is under way (rule 9). */
const SILENCE_MS = 10_000;
export const WAITING_FOR_MODEL = 'Waiting for the model';

export interface Line {
  /** Empty while a model works. */
  tool: string;
  summary: string;
}

/** Says what a run is at: at once when that changes, and again after each ten seconds without a word. */
export class Progress {
  readonly #clock: Clock;
  readonly #log: () => Logger;
  readonly #say: (l: Line) => void;
  #line: Line = { tool: '', summary: WAITING_FOR_MODEL };
  #timer: { cancel(): void } | null = null;
  #open = true;

  constructor(clock: Clock, log: () => Logger, say: (l: Line) => void) {
    this.#clock = clock;
    this.#log = log;
    this.#say = say;
    this.#again();
  }

  /** What is under way from now on; told when the present silence is over. */
  now(line: Line): void {
    this.#line = line;
  }
  /** The same, told at once. */
  tell(line: Line): void {
    this.now(line);
    this.#tell();
  }
  /** Something else reached the owner, such as a piece of the answer. */
  heard(): void {
    if (this.#open) this.#again();
  }
  stop(): void {
    this.#open = false;
    this.#timer?.cancel();
  }

  #tell(): void {
    if (!this.#open) return;
    try {
      this.#say(this.#line);
    } catch (e) {
      // The run is no longer this worker's, or the disk is full; both show themselves elsewhere.
      this.#log().info('runtime.progress', { lost: e instanceof Error ? e.name : 'unknown' });
    }
    this.#again();
  }
  #again(): void {
    this.#timer?.cancel();
    this.#timer = this.#clock.setTimer(SILENCE_MS, () => this.#tell());
  }
}
