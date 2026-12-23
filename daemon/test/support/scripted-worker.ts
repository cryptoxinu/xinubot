import type { RunContext, RunOutcome, RunWorker } from '../../src/engine/types.ts';

export type Script = (ctx: RunContext) => Promise<RunOutcome> | RunOutcome;

/** Reads what waits and is done. */
export const readAndEnd: Script = (ctx) => {
  ctx.commit((t) => void ctx.takeInputs(t));
  return { state: 'succeeded' };
};

/** Does what a test says: a script for the next runs in turn, then the usual one. */
export class ScriptedWorker implements RunWorker {
  usual: Script = readAndEnd;
  readonly next: Script[] = [];
  /** Every call, with what it was given. */
  readonly seen: RunContext[] = [];

  async execute(ctx: RunContext): Promise<RunOutcome> {
    this.seen.push(ctx);
    return (this.next.shift() ?? this.usual)(ctx);
  }
}

/** Works until its signal fires. */
export const untilStopped: Script = (ctx) =>
  new Promise((resolve) => {
    ctx.commit((t) => void ctx.takeInputs(t));
    ctx.signal.addEventListener('abort', () => resolve({ state: 'failed', reason: 'stopped' }), {
      once: true,
    });
  });
