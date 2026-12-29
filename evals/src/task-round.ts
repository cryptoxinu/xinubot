import { budgetOf } from './tasks/budgets.ts';
import { drawFrom } from './tasks/draw.ts';
import { k40 } from './tasks/errands.ts';
import { MANIFEST, TASKS } from './tasks/manifest.ts';
import type { DrawnTask } from './tasks/task.ts';

const reserved = new Set(['K33', 'K36', 'K37', 'K38', 'K43', 'K51', 'K52']);
export interface Part {
  id: string;
  turns: number;
  starts?: number;
  meaning: boolean;
  route: 'local' | 'plan' | 'key';
  waiting?: string;
}
function route(t: DrawnTask): Part['route'] {
  if (t.playLocal || t.id === 'K57') return 'local';
  // The signed plan covers an attended owner turn. Native judges, auxiliary models,
  // child and background runs, and lessons with a second session use the key.
  if (
    t.readOrder ||
    t.meaning ||
    t.taught ||
    t.again ||
    t.arrives ||
    t.bots ||
    t.photo ||
    t.moments ||
    t.lent ||
    t.work ||
    t.chrome?.owner ||
    t.sends === 'killed' ||
    ['K09', 'K22', 'K39', 'K40'].includes(t.id)
  )
    return 'key';
  return 'plan';
}
export function variants(id: string) {
  const make = TASKS[id];
  if (!make) throw Error('No builder for ' + id);
  return id === 'K40' ? [make, (draw: Parameters<typeof k40>[0]) => k40(draw, true)] : [make];
}
export function partsOfRound(ids: readonly string[] = MANIFEST.map((r) => r.id)): Part[] {
  return ids.map((id) => {
    const make = TASKS[id];
    if (!make) {
      if (!reserved.has(id)) throw Error('No estimate for ' + id);
      return {
        id,
        turns: budgetOf(id).steps + 1,
        route: 'key',
        meaning: true,
        waiting: 'builder has not joined',
      };
    }
    const task = make(drawFrom(1), '/');
    const via = route(task);
    const starts = variants(id).length + Number(!!task.again || !!task.taught?.say);
    const turns =
      task.traces.golden.length +
      (task.taught?.say === undefined ? 0 : 2) +
      (id === 'K40' ? k40(drawFrom(1), true).traces.golden.length : 0) +
      Number(['K09', 'K22'].includes(id));
    if (task.id !== id || (!turns && via !== 'local')) throw Error('No estimate for ' + id);
    return {
      id,
      turns,
      starts,
      route: via,
      meaning: !!task.meaning,
      ...(task.waitingFor ? { waiting: task.waitingFor } : {}),
    };
  });
}
export const ROUND = 10_000_000;
const MAX = 5_000_000;
export interface Job {
  ids: string[];
  estimateMicro: number;
  capMicro: number;
}
const price = (micro: number | undefined, id: string) => {
  if (micro === undefined || !Number.isSafeInteger(micro) || micro < 0) throw Error('No estimate for ' + id);
  return micro;
};
/** Each fresh daemon writes its own prefix. Only the first job pays for calibrating the judge. */
export function split(
  ids: readonly string[],
  prices: ReadonlyMap<string, number>,
  judge: number,
  cap = MAX,
): Job[] {
  if (!Number.isSafeInteger(cap) || cap <= 0 || cap > MAX || new Set(ids).size !== ids.length || !ids.length)
    throw Error('Invalid task round');
  const jobs: Job[] = [];
  let job: Job = { ids: [], estimateMicro: price(judge, 'judge'), capMicro: cap };
  for (const id of ids) {
    const cost = price(prices.get(id), id);
    if ((job.estimateMicro + cost) * 5 > cap * 4 && job.ids.length) {
      jobs.push(job);
      job = { ids: [], estimateMicro: 0, capMicro: cap };
    }
    job.ids.push(id);
    job.estimateMicro += cost;
    if (job.estimateMicro * 5 > cap * 4) throw Error(id + ' cannot fit with the reserve');
  }
  jobs.push(job);
  // Leave room for the last job's per-request holds. Move whole cases, keeping manifest order.
  for (let i = jobs.length - 1; i > 0; i--) {
    const left = jobs[i - 1],
      right = jobs[i];
    if (!left || !right) throw Error('Missing job');
    while (left.ids.length > 1) {
      const id = left.ids.at(-1) ?? '';
      const cost = price(prices.get(id), id);
      if (right.estimateMicro + cost >= left.estimateMicro) break;
      left.ids.pop();
      left.estimateMicro -= cost;
      right.ids.unshift(id);
      right.estimateMicro += cost;
    }
  }
  if (jobs.reduce((sum, j) => sum + Math.ceil((j.estimateMicro * 5) / 4), 0) > ROUND)
    throw Error('The round would pass $10 with the reserve');
  return jobs.map((j) => ({
    ...j,
    capMicro: Math.max(1, Math.ceil((j.estimateMicro * 5) / 4)),
  }));
}
/** Stop before starting a job when what remains cannot cover its estimate plus the reserve. */
export function beforeJob(job: Job, spent: number): number {
  const room = ROUND - price(spent, 'the preceding jobs');
  const cap = job.capMicro;
  if (
    !Number.isSafeInteger(cap) ||
    cap > room ||
    cap > MAX ||
    cap <= 0 ||
    price(job.estimateMicro, 'job') * 5 > cap * 4
  )
    throw Error(job.ids[0] + ' did not start. The round could pass $10.');
  return cap;
}
