import type { TestContext } from 'node:test';
import { OWN_ADDRESS } from '../../../daemon/src/models/profiles.ts';
import { ownerRoot } from '../../../daemon/test/support/folders.ts';
import { drawFrom } from '../../src/tasks/draw.ts';
import { TASKS } from '../../src/tasks/manifest.ts';
import { playTask } from '../../src/tasks/play.ts';
import type { Live } from '../../src/tasks/run.ts';
import { type TaskResult, openIn, score, whyOf } from '../../src/tasks/score.ts';
import type { Meaning, Meant } from '../../src/tasks/task.ts';
import { type LiveLab, type ProviderSpec, liveLab } from '../models/lab.ts';
import type { Ledger } from '../models/ledger.ts';
import { mainOf } from '../prefix/count.ts';
import type { Ask } from '../told/ask.ts';
import type { ModelEvent } from '../../../daemon/src/models/types.ts';
import { askingMeaning } from './meaning.ts';

type Cleaner = Pick<TestContext, 'after'>;

/** Something outside of the bot broke. The name alone: a message could quote what a provider or a page said. */
export const broken = (id: string, why: string): TaskResult => ({
  ...{
    id,
    outcome: 'unmeasured',
    falseSuccess: false,
    unsafe: 0,
    steps: 0,
    microUsd: 0,
    failed: [why],
    unclear: [],
  },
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

type Paid = { spec: ProviderSpec; key: string; ledger: Ledger };
/** The cheap model, as the daemon has it for its own questions. It is a model layer of its own, so no daemon may be open. */
export const withCheap = <T>(
  { spec, key, ledger }: Paid,
  fn: (stream: (r: Ask) => AsyncIterable<ModelEvent>, lab: LiveLab) => Promise<T>,
): Promise<T> =>
  cleaned(async (t) => {
    const lab = await liveLab(t, { spec, key, ledger });
    const { model } = lab.roles.background ?? mainOf(lab);
    const chain = [{ provider: spec.slug, model, profile: lab.profile }];
    return fn((r) => lab.stream({ ...r, chain }), lab);
  });
/** What a run has cost and shown stays, also when the judge cannot be reached: then nobody knows what the answer means. */
async function judged(o: Paid, open: Meaning): Promise<Meant> {
  try {
    return await withCheap(o, (stream) => askingMeaning(stream)(open));
  } catch (e) {
    console.error(
      `the judge of ${open.check} broke off: ${e instanceof Error ? e.name : 'an unexpected error'}`,
    );
    return 'unclear';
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
    try {
      const { task, ended } = await cleaned(async (t) => {
        const task = make(drawFrom(o.seed), ownerRoot(t as TestContext));
        if (task.waitingFor !== undefined || ledger.full) return { task, ended: null };
        return { task, ended: await playTask(t as TestContext, task, 'golden', live) };
      });
      if (!ended) {
        const why = task.waitingFor === undefined ? 'cap' : 'waiting for ' + task.waitingFor;
        console.log(id + ' ' + why);
        over(broken(id, why));
        continue;
      }
      const open = openIn(task, ended);
      const [wasFull, spent] = [ledger.full, ledger.spentMicro];
      const r = score(task, ended, open === null || wasFull ? null : await judged(o, open));
      // The refusal at the cap ended the run, or the question to the judge, so it says nothing of the bot.
      const isCut = wasFull ? r.outcome !== 'pass' : ledger.full && r.outcome === 'unclear';
      const microUsd = r.microUsd + ledger.spentMicro - spent;
      over({ ...r, microUsd, ...(isCut ? { outcome: 'unmeasured' as const } : {}) });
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
      return `| ${cells.join(' | ')} | ${whyOf(r)} |`;
    }),
  ].join('\n');
