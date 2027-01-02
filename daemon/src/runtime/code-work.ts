import { isBelow } from '../engine/links.ts';
import { type Reader, isOwnersTurn } from '../engine/rows.ts';
import { LeaseLost, LegEnded, type RunContext, type RunOutcome } from '../engine/types.ts';
import type { Logger } from '../log.ts';
import { Registry } from '../registry.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Executor } from '../tools/executor.ts';
import { refOf } from '../tools/outcome.ts';
import type { Called } from '../tools/types.ts';
import { ownMessage } from './input.ts';

/** One call of a tool, through the same door as a call of a model: its policy, its step and its labels. */
export type CodeCall = (name: string, operation: string, args: object) => Promise<Called>;
/**
 * Work that code can do from its first call to its answer, since it was learned before (R-381). It gives what ends the
 * run, which puts a message or a card. Null: a model goes on, with all that was done until then in its rows.
 */
export type CodeWork = (
  m: { words: string; runId: string },
  call: CodeCall,
) => Promise<((t: Tx) => void) | null>;
const works = new Registry<string, CodeWork>('work of code');
/** In `wire` only. */
export const registerCodeWork = (name: string, work: CodeWork): void => works.add(name, work);

interface CodeWorkParts {
  log: () => Logger;
  store: () => Store;
  executor: Executor;
  /** Whether the owner said of this message who is to answer it. Then that one does, and no code in its place (R-736). */
  isForOne?: (r: Reader, messageId: string, space: string) => boolean;
}
/** Asked after the turn handlers and before the first request of an order of the owner. */
export class CodeWorks {
  readonly #p: CodeWorkParts;

  constructor(p: CodeWorkParts) {
    this.#p = p;
  }

  /** How the run has ended or what it waits for, without a request to any model. Null: a model has to go on. */
  async run(ctx: RunContext): Promise<RunOutcome | null> {
    const { run } = ctx;
    if (works.keys().length === 0 || !isOwnersTurn(run) || isBelow(run)) return null;
    // Null too once a step was made, so a crash in the middle leaves the rest to a model.
    const found = this.#p.store().readTx((r) => {
      const own = ownMessage(r, run);
      return own !== null && this.#p.isForOne?.(r, own.id, run.space) === true ? null : own;
    });
    if (found === null || found.hasFile || found.pictures.length > 0) return null;
    const view = this.#p.executor.as({ progress: () => undefined });
    let n = 0;
    const held: { waits: RunOutcome | null } = { waits: null };
    const call: CodeCall = async (name, operation, args) => {
      if (ctx.signal.aborted) throw new LeaseLost();
      n += 1;
      const done = await view.call({ id: `code-${n}`, name, args: { op: operation, ...args } }, ctx);
      const { stepId, wait } = done;
      // The owner has taken the computer meanwhile. Nothing more begins until they give it back.
      if (wait !== undefined)
        held.waits = {
          ...{ state: 'needs_owner', needs: wait.needs, ref: refOf(stepId, wait), until: wait.expiresAt },
        };
      return done;
    };
    for (const name of works.keys()) {
      try {
        const ends = await works.get(name)?.({ words: found.words, runId: run.id }, call);
        if (ctx.signal.aborted) throw new LeaseLost();
        if (held.waits !== null) return held.waits;
        if (ends == null) {
          if (n > 0) return null;
          continue;
        }
        // What the owner has written meanwhile is for a model, which finds the rows.
        if (this.#hasMore(run.threadId, found.id)) return null;
        ctx.endHandled({ by: name, readTo: found.seq }, ends);
        return { state: 'succeeded' };
      } catch (e) {
        if (e instanceof LeaseLost || e instanceof LegEnded || ctx.signal.aborted) throw e;
        this.#p.log().error('runtime.code_work', e, { run: run.id, work: name });
        return held.waits;
      }
    }
    return null;
  }
  #hasMore(threadId: string, but: string): boolean {
    return this.#p
      .store()
      .readTx(
        (r) =>
          r
            .prepare(
              "SELECT 1 FROM messages WHERE thread_id = ? AND role = 'owner' AND run_id IS NULL AND id <> ? LIMIT 1",
            )
            .get([threadId, but]) !== undefined,
      );
  }
}
