import { hasGoneOn } from '../engine/again.ts';
import { findRun } from '../engine/rows.ts';
import type { Budget } from '../engine/types.ts';
import type { Logger } from '../log.ts';
import type { AllowedChain, ModelClient } from '../models/types.ts';
import type { Clock, Redactor } from '../ports.ts';
import type { Store } from '../store/index.ts';
import type { LabelStore } from '../tools/types.ts';
import type { Contexts } from './context.ts';
import { judge, orderIn } from './declined.ts';
import { closeOpen, harmBefore, openOnes } from './harm.ts';
import { plainText } from './history.ts';
import type { Late } from './late.ts';
import { checked, contextPolicy } from './provider-check.ts';
import type { ResolveModels } from './resolve-models.ts';
import type { Sessions } from './session.ts';

interface Parts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  redactor: () => Redactor;
  client: () => ModelClient;
  allowed: () => AllowedChain;
  budget: () => Budget;
  labels: LabelStore;
  contexts: Contexts;
  sessions: Sessions;
  resolveModels: ResolveModels;
}

/**
 * Answers that the owner has had since before this start, and that nobody has judged, as the daemon ended meanwhile
 * (L42e, rule 43). Each is given to `add` with a new question to the judge. What has gone on since is left as it is.
 */
export async function judgeStillOpen(p: Parts, add: (l: Late) => void): Promise<void> {
  for (const { runId, open } of p.store().readTx(openOnes))
    try {
      const late = await lateOf(p, runId, open);
      if (late === null) p.store().tx((t) => closeOpen(t, runId));
      else add(late);
    } catch (e) {
      // The others are still to come, and this one with the next start.
      p.log().error('runtime.still_open', e, { run: runId });
    }
}

async function lateOf(
  p: Parts,
  runId: string,
  { judging: stepId, by }: ReturnType<typeof openOnes>[number]['open'],
): Promise<Late | null> {
  const { run, harm } = p.store().readTx((r) => {
    const found = findRun(r, runId);
    const isOver = found?.state !== 'succeeded' || hasGoneOn(r, found);
    return isOver ? { run: null, harm: [] } : { run: found, harm: harmBefore(r, found) };
  });
  const session = run === null ? null : await p.sessions.current(run.threadId);
  const kept = session === null ? null : await p.contexts.step(stepId);
  if (run === null || session === null || kept?.step.ref == null) return null;
  const { ref, output } = kept.step;
  const { labels } = p.labels.read(run.threadId);
  const policy = contextPolicy(labels, run.space);
  const wanted = { ...orderIn(await p.contexts.load(session, runId)), refused: harm.join('\n\n') };
  const { chain } = checked(p.allowed(), await p.resolveModels('background', run), policy);
  const answer = by === 'provider' || output === null ? null : plainText(output.parts.map((x) => x.block));
  const stop = new AbortController();
  return {
    ...{ runId, ref, stop: () => stop.abort() },
    held: {
      ...{ by, stepId },
      takeBack: (t, verdict) => p.contexts.takeBack(t, { stepId, ...kept }, { by, verdict }, labels),
    },
    verdict: judge(p, {
      ...{ runId, stepId, chain, policy, wanted, answer, signal: stop.signal },
      budget: p.budget().quiet(),
    }),
  };
}
