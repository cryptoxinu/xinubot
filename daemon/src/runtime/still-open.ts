import { findRun } from '../engine/rows.ts';
import type { Budget } from '../engine/types.ts';
import type { Logger } from '../log.ts';
import type { AllowedChain, ModelClient } from '../models/types.ts';
import type { Clock, Redactor } from '../ports.ts';
import type { Store } from '../store/index.ts';
import type { LabelStore } from '../tools/types.ts';
import type { Contexts } from './context.ts';
import { judge } from './declined.ts';
import { openOnes, ordersTo, settle, wantedIn } from './harm.ts';
import { plainText } from './history.ts';
import type { Late } from './late.ts';
import { checked, contextPolicy } from './provider-check.ts';
import type { ResolveModels } from './resolve-models.ts';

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
  resolveModels: ResolveModels;
}

/**
 * Answers that the owner has had since before this start, and that nobody has judged, as the daemon ended meanwhile
 * (L42e, rule 43). Each is given to `add` with a new question to the judge, also when the talk has gone on since: then no
 * way on comes below it any more, and what the order was still counts. One that can be asked about no more stands as such.
 */
export async function judgeStillOpen(p: Parts, add: (l: Late) => void): Promise<void> {
  for (const { runId, open } of p.store().readTx(openOnes))
    try {
      const late = await lateOf(p, runId, open);
      if (late === null) p.store().tx((t) => settle(t, runId, open.judging, null, p.clock.now()));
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
  const { run, orders } = p.store().readTx((r) => {
    const found = findRun(r, runId);
    return { run: found, orders: found === null ? [] : ordersTo(r, found, stepId) };
  });
  const kept = await p.contexts.step(stepId);
  if (run === null || orders.length === 0 || kept?.step.ref == null) return null;
  const { ref, output } = kept.step;
  const { labels } = p.labels.read(run.threadId);
  const policy = contextPolicy(labels, run.space);
  // From the rows, as the history of the talk may be another one by now.
  const wanted = wantedIn(orders);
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
