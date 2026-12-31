import type { TestContext } from 'node:test';
import { SHIPPED } from '../../../daemon/src/models/vendor-list.ts';
import { textTokens } from '../../../daemon/src/prompt/estimate.ts';
import { noChrome } from '../../../daemon/test/support/chrome-lab.ts';
import { ownerRoot } from '../../../daemon/test/support/folders.ts';
import { ON_MAC } from '../../../daemon/test/support/sandbox-lab.ts';
import { type Part, variants, split } from '../../src/task-round.ts';
import { drawFrom } from '../../src/tasks/draw.ts';
import { TASKS } from '../../src/tasks/manifest.ts';
import { MEANINGS } from '../../src/tasks/meanings.ts';
import { playTask } from '../../src/tasks/play.ts';
import { score, whyOf } from '../../src/tasks/score.ts';
import type { DrawnTask, Meter, Outcome } from '../../src/tasks/task.ts';
import { fullPrefix } from '../prefix/count.ts';
import { meaningRequest } from './meaning.ts';
import { cleaned } from './play.ts';

const catalogue =
  SHIPPED.vendors
    .find((v) => v.wire === 'anthropic')
    ?.models.filter((m) => m.prices.length)
    .sort((a, b) => (a.prices[0]?.output ?? 0) - (b.prices[0]?.output ?? 0)) ?? [];
// Same order as suggestEntry. The live workflow takes these roles from GET /models.
export const roles = {
  primary: catalogue[Math.floor(catalogue.length / 2)],
  writing: catalogue.at(-1),
  background: catalogue[0],
};
interface Amount {
  low: number;
  likely: number;
  highest: number;
}
export function cost(r: Meter): Amount {
  const base = roles[r.role]?.prices[0];
  if (!base) throw Error('Missing price for ' + r.role);
  const rates = (n: number) => base.steps?.filter((s) => n > s.above).at(-1) ?? base;
  const bill = (input: number, read: number, write: number, output: number) => {
    const p = rates(input + read + write);
    return (
      Math.ceil(input * p.input) +
      Math.ceil(read * (p.cachedRead ?? p.input)) +
      Math.ceil(write * (p.cacheWrite ?? p.input)) +
      Math.ceil(output * p.output)
    );
  };
  const low = bill(r.input, r.cachedRead, r.cacheWrite, r.output);
  const likely = bill(
    Math.max(0, r.tokens - r.cachedRead - r.cacheWrite),
    r.cachedRead,
    r.cacheWrite,
    Math.min(r.maxOutput, Math.max(300, r.output)),
  );
  const bytes = r.bytes + 8192;
  const worst = rates(bytes);
  const highest =
    Math.ceil(bytes * Math.max(worst.input, worst.cacheWrite ?? 0, worst.cacheWriteLong ?? 0)) +
    Math.ceil(r.maxOutput * worst.output) +
    2;
  return { low, likely: Math.max(low, likely), highest };
}
function judge(m: Parameters<typeof meaningRequest>[0]): Meter {
  const req = meaningRequest(m);
  const wire = JSON.stringify(req);
  return {
    role: 'background',
    bytes: Buffer.byteLength(wire),
    tokens: textTokens(wire),
    input: Math.ceil(Buffer.byteLength(wire) / 4),
    cachedRead: 0,
    cacheWrite: 0,
    output: 6,
    maxOutput: req.maxOutputTokens,
  };
}
export function measured(task: DrawnTask, ended: Outcome): Meter[] {
  const m = task.meaning?.(ended);
  return [...(ended.requests ?? []), ...(m ? [judge(m)] : [])];
}
/** Why the script of a task has no measured price on this machine. */
class NoPrice extends Error {}
/** The requests of a run that did the whole job. One that ended early made fewer, and would look cheaper than it is. */
export function priced(
  task: DrawnTask,
  ended: Outcome,
  here = { chrome: noChrome === false, sandbox: ON_MAC.skip === false },
): Meter[] {
  const r = score(task, ended, task.meaning?.(ended).right ?? null);
  if (r.outcome === 'pass') return measured(task, ended);
  throw new NoPrice(
    task.chrome !== undefined && !here.chrome
      ? 'a real Chrome, which only the Mac has'
      : task.needs.includes('shell') && !here.sandbox
        ? 'the sandbox of macOS, which only the Mac has'
        : `script unavailable on ${process.platform} (${whyOf(r)})`,
  );
}
const total = (rs: Meter[]) =>
  rs
    .map(cost)
    .reduce((a, b) => ({ low: a.low + b.low, likely: a.likely + b.likely, highest: a.highest + b.highest }), {
      low: 0,
      likely: 0,
      highest: 0,
    });
const calibration = MEANINGS.map(judge);
export function jobsFor(parts: Part[], requests: Map<string, Meter[]>, cap: number) {
  const prices = new Map(
    parts.map((p) => {
      const calls = requests.get(p.id);
      if (!calls || (!calls.length && p.route !== 'local')) throw Error('No measured price for ' + p.id);
      return [p.id, total(calls).likely] as const;
    }),
  );
  return split(
    parts.map((p) => p.id),
    prices,
    total(calibration).likely,
    cap * 1_000_000,
  );
}
function provisional(part: Part): Meter[] {
  if (part.route === 'local') return [];
  const prompt = JSON.stringify([fullPrefix(), TASKS[part.id]?.(drawFrom(1), '/').asks ?? '']);
  const prefix = textTokens(prompt);
  const calls: Meter[] = Array.from({ length: part.turns }, (_, i) => ({
    role: 'primary',
    tokens: prefix + 1000,
    input: 1000,
    cachedRead: i ? prefix : 0,
    cacheWrite: i ? 0 : prefix,
    output: 300,
    maxOutput: 8000,
    bytes: Buffer.byteLength(prompt) + 3500,
  }));
  const sample = MEANINGS[0];
  if (sample) for (let i = 0; i < 1 + Number(part.meaning); i++) calls.push(judge(sample));
  return calls;
}
async function sample(p: Part) {
  const calls: Meter[] = [];
  for (const make of variants(p.id)) {
    await cleaned(async (cleaner) => {
      const t = cleaner as TestContext;
      const task = make(drawFrom(1), ownerRoot(t));
      const ended = await playTask(t, task, 'golden');
      calls.push(...priced(task, ended));
    });
  }
  if (!calls.length && p.route !== 'local') throw Error('no requests');
  return calls;
}
const usd = (n: number) => '$' + (Math.ceil(n / 10000) / 100).toFixed(2);
function report(label: string, calls: Meter[]) {
  const { low, likely, highest } = total(calls);
  const tokens = calls.reduce((n, r) => n + r.tokens, 0);
  const output = calls.reduce((n, r) => n + r.maxOutput, 0);
  console.log(
    label +
      ' ' +
      calls.length +
      ' requests, ' +
      tokens +
      ' input, ' +
      output +
      ' output limit, low ' +
      usd(low) +
      ', likely ' +
      usd(likely) +
      ', highest ' +
      usd(highest),
  );
}
export async function forecast(round: Part[], cap: number) {
  console.log('Models', roles.primary?.id, roles.writing?.id, roles.background?.id);
  console.log(
    'Low uses scripted replies and observed cache hits. Likely uses prompt estimates and at least 300 output tokens up to each limit. Highest prices these requests cold at byte bounds and maximum output. Retries must reserve separately. The sitting stops at $10.',
  );
  const calls = new Map<string, Meter[]>();
  report('Calibration', calibration);
  for (const p of round) {
    let waiting = p.waiting;
    let rs: Meter[] = [];
    if (!waiting) {
      try {
        rs = await sample(p);
      } catch (e) {
        waiting =
          e instanceof NoPrice
            ? e.message
            : 'script unavailable on ' +
              process.platform +
              ' (' +
              (e instanceof Error ? e.name : 'error') +
              ')';
      }
    }
    if (waiting) {
      console.log(
        p.id +
          ' provisional, waiting for ' +
          waiting +
          '. Full shipping prefix and scripted turns or missing builder step budget.',
      );
      rs = provisional(p);
    }
    calls.set(p.id, rs);
    report(p.id, rs);
  }
  for (const [label, parts] of [
    ['Whole manifest', round],
    ['Paid beside plan', round.filter((p) => p.route === 'key')],
  ] as const) {
    report(label, [...calibration, ...parts.flatMap((p) => calls.get(p.id) ?? [])]);
    try {
      for (const j of jobsFor(parts, calls, cap))
        console.log('Job ' + usd(j.estimateMicro) + ' reserved ' + usd(j.capMicro) + ' ' + j.ids.join(', '));
    } catch (e) {
      console.log('Cannot authorize this split. ' + (e instanceof Error ? e.message : 'unknown price'));
    }
  }
}
