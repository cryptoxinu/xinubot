import { takesUp } from '../engine/again.ts';
import { LeaseLost, LegEnded, type RunContext } from '../engine/types.ts';
import type { ModelClient, ModelInfo, ModelRef } from '../models/types.ts';
import { HANDOVER_MAX_CHARS, handoverWouldCut } from './claude-plan/handover.ts';
import type { NoteHere } from './pictures.ts';
import { type CompactionParts, Compactor } from './compaction.ts';
import { type Entry, tokensOf } from './history.ts';
import { prefixTokens } from '../prompt/estimate.ts';
import { type ContextLimits, contextLimits } from './limits.ts';
import type { ResolveModels } from './resolve-models.ts';
import type { Session } from './session.ts';

export interface PlanCompactParts extends CompactionParts {
  client: () => ModelClient;
  resolveModels: ResolveModels;
}

/** What the catalogue knows of a model (matched by provider and model, as the native lane matches it). */
function infoOf(known: readonly ModelInfo[], ref: ModelRef): ModelInfo | undefined {
  return known.find((m) => m.provider === ref.provider && m.model === ref.model);
}

/**
 * Whether the plan lane must compact before it starts: the history is over the between-turns token budget (N25/LN-17),
 * or the record that would be handed to the child is char-cut (LN-27). The char cut (120k) bites below the token
 * threshold, so a conversation in that window would otherwise reach the child only truncated, losing the opening a
 * compaction keeps. Either way L05 summarizes the opening rather than letting the handover drop it raw.
 */
export function needsPlanCompaction(
  history: readonly Entry[],
  limits: Pick<ContextLimits, 'betweenTurns'>,
  o: { now: number; maxChars: number; noteOf: NoteHere; goesOn?: boolean },
): boolean {
  return tokensOf(history) > limits.betweenTurns || handoverWouldCut(history, o);
}

/**
 * Runs L05's {@link Compactor} before the plan (`runtime`) lane starts, when the daemon's history — the one truth — has
 * grown past what a turn may carry (N25/LN-17). The native lane does this inside its own loop; the plan lane's child is
 * handed a *record* (see handover), so without this a long conversation would reach the child only char-cut, losing the
 * notes a compaction saves. With it the handover carries the summarized opening instead.
 *
 * The threshold and the cut sizes are taken from the background model's window. `betweenTurns` is the same fixed value
 * for every model with a real context window (the plan's subscription model and the background model are both large
 * Claude models), so the background model — already resolved here to write the notes — stands in for the model that
 * will go on without changing where the threshold lies.
 *
 * Returns the new session and history, or null when nothing was done: the history still fits, no model is known, or the
 * run was stopped mid-compaction. On null the caller keeps the session and history it had, and the handover's own
 * char-cut remains the last guard.
 */
export function planCompactor(
  p: PlanCompactParts,
): (
  ctx: RunContext,
  session: Session,
  history: Entry[],
) => Promise<{ session: Session; history: Entry[] } | null> {
  const compactor = new Compactor(p);
  return async (ctx, session, history) => {
    const { run } = ctx;
    try {
      const kind = run.attended ? 'attended' : 'unattended';
      const [known, wanted] = [await p.client().catalogue(), await p.resolveModels('background', run)];
      const first = wanted[0];
      if (first === undefined) return null;
      const info = infoOf(known, first);
      if (info === undefined) return null;
      const limits = contextLimits(info, kind, prefixTokens(session.prefix));
      const want = needsPlanCompaction(history, limits, {
        now: p.clock.now(),
        maxChars: HANDOVER_MAX_CHARS,
        noteOf: (blob) => p.noteOf(blob, run.threadId),
        goesOn: takesUp(run) || history.some((e) => e.run === run.id),
      });
      if (!want) return null;
      return await compactor.compact({
        ...{ ctx, session, prefix: session.prefix, history, next: [] },
        ...{ begun: history.some((e) => e.run === run.id && e.role === 'user'), limits },
        ...{ background: { chain: wanted, info }, answered: () => undefined },
      });
    } catch (e) {
      // A lost lease or an ended leg means the run was taken or is over: let the worker's own handling see it. Any
      // other failure of a best-effort compaction is not a reason to fail the turn — the char-cut guard still holds.
      if (e instanceof LeaseLost || e instanceof LegEnded) throw e;
      p.log().error('runtime.plan_compact', e, { run: run.id });
      return null;
    }
  };
}
