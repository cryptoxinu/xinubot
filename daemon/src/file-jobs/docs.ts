import { XinuError } from '../errors.ts';
import { pause } from '../clock.ts';
import type { Helper } from '../helper/client.ts';
import type { Clock } from '../ports.ts';
import type { DocsAsk } from './types.ts';

/** Between two looks at a step. A short one is seen soon, and a long one is asked for once a second. */
const FIRST_LOOK_MS = 200;
const LAST_LOOK_MS = 1000;
/** So long the worker may take to end before nobody can say what became of it (rule 11). */
export const CANCEL_MS = 30_000;

/** The steps that Xinu Host does for a job, one after the other. It asks only while a job waits for a step. */
export class DocsWorker {
  readonly #helper: () => Helper;
  readonly #clock: Clock;
  constructor(helper: () => Helper, clock: Clock) {
    [this.#helper, this.#clock] = [helper, clock];
  }

  /** `step`: the name of the folder that gets what is made. `done`: hears how many pages are ready. */
  async run(
    jobId: string,
    step: string,
    ask: DocsAsk,
    { signal, done }: { signal: AbortSignal; done: (pages: number) => void },
  ): Promise<void> {
    signal.throwIfAborted();
    const { started } = await this.#helper().call('docs.start', { jobId, step, ...ask });
    if (!started) throw new XinuError('conflict', 'the Mac is still busy with another file');
    for (let wait = FIRST_LOOK_MS; ; wait = Math.min(wait * 1.5, LAST_LOOK_MS)) {
      await pause(this.#clock, wait, signal);
      signal.throwIfAborted();
      const now = await this.#helper().call('docs.status', { jobId });
      signal.throwIfAborted();
      done(now.done);
      if (now.state === 'running') continue;
      if (now.state === 'done' && now.step === step) return;
      if (now.state === 'failed')
        throw new XinuError(now.code ?? 'tool_failed', now.message ?? 'the Mac could not work on the file');
      throw new XinuError('tool_failed', 'the program that works on files has ended before it was done');
    }
  }

  /** True when no worker of this job is left. False when nobody has said so in time. */
  async cancel(jobId: string, ms = CANCEL_MS): Promise<boolean> {
    const done = Promise.withResolvers<boolean>();
    const timer = this.#clock.setTimer(ms, () => done.resolve(false));
    const until = this.#clock.now() + ms;
    const ask = async (): Promise<boolean> => {
      for (;;) {
        const isEnded = await this.#helper()
          .call('docs.cancel', { jobId })
          .then(
            ({ ended }) => ended,
            () => false,
          );
        if (isEnded || this.#clock.now() >= until) return isEnded;
        await pause(this.#clock, LAST_LOOK_MS);
        if (this.#clock.now() >= until) return false;
      }
    };
    void ask().then(done.resolve, () => done.resolve(false));
    try {
      return await done.promise;
    } finally {
      timer.cancel();
    }
  }
}
