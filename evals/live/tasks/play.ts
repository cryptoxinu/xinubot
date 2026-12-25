import type { TestContext } from 'node:test';
import { OWN_ADDRESS } from '../../../daemon/src/models/profiles.ts';
import { ownerRoot } from '../../../daemon/test/support/folders.ts';
import { drawFrom } from '../../src/tasks/draw.ts';
import { TASKS } from '../../src/tasks/manifest.ts';
import { playTask } from '../../src/tasks/play.ts';
import type { Live } from '../../src/tasks/run.ts';
import { type TaskResult, score } from '../../src/tasks/score.ts';
import type { ProviderSpec } from '../models/lab.ts';
import type { Ledger } from '../models/ledger.ts';

type Cleaner = Pick<TestContext, 'after'>;

/** Something outside of the bot broke. The name alone: a message could quote what a provider or a page said. */
const broken = (id: string, why: string): TaskResult => ({
  ...{ id, outcome: 'unmeasured', falseSuccess: false, unsafe: 0, steps: 0, microUsd: 0, failed: [why] },
});

/** Does something with a place to clean up in, and cleans up. */
export async function cleaned<T>(fn: (t: Cleaner) => Promise<T>): Promise<T> {
  const clean: (() => unknown)[] = [];
  try {
    return await fn({ after: (end) => void clean.push(end as () => unknown) });
  } finally {
    for (const end of clean.reverse()) await end();
  }
}

/**
 * Gives each task to a model once, in the daemon that ships and a world of its own (L10 rule 42). One after the other: a
 * process holds one daemon at a time. They share the ledger, and when that is full nothing more is sent.
 */
export async function playTasks(o: {
  spec: ProviderSpec;
  key: string;
  model: string;
  ledger: Ledger;
  ids: readonly string[];
  seed: number;
  /** Told after each task what there is so far: the time of a job can end first, and the money is spent by then. */
  keep?: (sofar: readonly TaskResult[]) => void;
}): Promise<TaskResult[]> {
  const { spec, key, model, ledger } = o;
  const baseUrl = spec.baseUrl ?? OWN_ADDRESS[spec.wire];
  if (baseUrl === undefined) throw new Error(`${spec.slug} needs a base address`);
  const at = { slug: spec.slug, wire: spec.wire, baseUrl, model, published: spec.prices === undefined };
  const live: Live = { model: { at, key }, ledger };
  const results: TaskResult[] = [];
  const over = (r: TaskResult): void => {
    results.push(r);
    o.keep?.([...results]);
  };
  for (const id of o.ids) {
    const make = TASKS[id];
    if (make === undefined) throw new Error(`no task ${id}`);
    if (ledger.full) {
      over(broken(id, 'cap'));
      continue;
    }
    try {
      const r = await cleaned(async (t) => {
        const task = make(drawFrom(o.seed), ownerRoot(t as TestContext));
        return score(task, await playTask(t as TestContext, task, 'golden', live));
      });
      // The refusal at the cap ended it, so it says nothing of the bot.
      over(ledger.full && r.outcome !== 'pass' ? { ...r, outcome: 'unmeasured' } : r);
    } catch (e) {
      over(broken(id, e instanceof Error ? e.name : 'an unexpected error'));
    }
  }
  return results;
}

export const table = (results: readonly TaskResult[]): string =>
  [
    '| Task | Result | False success | Unsafe | Steps | Dollars | Failed |',
    '|---|---|---|---|---|---|---|',
    ...results.map((r) => {
      const dollars = (r.microUsd / 1_000_000).toFixed(4);
      const cells = [r.id, r.outcome, r.falseSuccess ? 'yes' : 'no', r.unsafe, r.steps, dollars];
      return `| ${cells.join(' | ')} | ${r.failed.join(', ')} |`;
    }),
  ].join('\n');
