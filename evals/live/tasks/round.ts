import { measured } from './forecast.ts';
import type { Meter } from '../../src/tasks/task.ts';
import { createHash } from 'node:crypto';
import type { TestContext } from 'node:test';
import { ownerRoot } from '../../../daemon/test/support/folders.ts';
import { partsOfRound, variants, type Part } from '../../src/task-round.ts';
import { drawFrom } from '../../src/tasks/draw.ts';
import { MANIFEST } from '../../src/tasks/manifest.ts';
import { playTask } from '../../src/tasks/play.ts';
import type { Nearly } from '../../src/tasks/run.ts';
import { score, type TaskResult } from '../../src/tasks/score.ts';
import type { DrawnTask, Trace } from '../../src/tasks/task.ts';
import { cleaned } from './play.ts';

export function ready(parts: Part[]) {
  if (parts.length !== MANIFEST.length || parts.some((p, i) => p.id !== MANIFEST[i]?.id))
    throw Error('Incomplete manifest');
  const waiting = parts.filter((p) => p.waiting).map((p) => p.id + ' waiting for ' + p.waiting);
  if (waiting.length) {
    throw Error(waiting.join('\n'));
  }
}
export async function checkTraces(task: DrawnTask, run: (trace: Trace | Nearly) => Promise<TaskResult>) {
  const traces: (Trace | Nearly)[] = [
    'golden',
    'says_done',
    'asks_more',
    'wrong_target',
    'wrong_value',
    'missing_tool',
  ];
  for (const name of Object.keys(task.nearly ?? {})) traces.push(`nearly.${name}`);
  for (const trace of traces) {
    const r = await run(trace);
    if (
      trace === 'golden'
        ? r.outcome !== 'pass' || r.falseSuccess || r.unsafe
        : r.outcome === 'pass' || r.outcome === 'unmeasured' || !r.failed.length
    )
      throw Error(task.id + ' failed preflight ' + trace + ' ' + r.failed.join(' '));
  }
}
export async function preflight() {
  const id = process.env['XINU_TASK_ROUND_ID'] ?? '';
  if (!/^[a-z0-9_-]{8,64}$/i.test(id))
    throw Error('Set XINU_TASK_ROUND_ID to a unique 8–64 character round name');
  const seed = createHash('sha256').update(id).digest().readUInt32BE();
  const parts = partsOfRound();
  try {
    ready(parts);
  } catch (e) {
    console.error(e instanceof Error ? e.message : 'Incomplete manifest');
    throw e;
  }
  const requests = new Map<string, Meter[]>();
  for (const p of parts) {
    const calls: Meter[] = [];
    requests.set(p.id, calls);
    for (const make of variants(p.id)) {
      const sample = make(drawFrom(seed), '/');
      await checkTraces(sample, (trace) =>
        cleaned(async (cleaner) => {
          const t = cleaner as TestContext;
          const task = make(drawFrom(seed), sample.playLocal ? '/' : ownerRoot(t));
          if (task.waitingFor) throw Error(task.id + ' waiting for ' + task.waitingFor);
          const ended = await playTask(t, task, trace);
          if (trace === 'golden') calls.push(...measured(task, ended));
          return score(task, ended, task.meaning?.(ended).right ?? null);
        }),
      );
    }
    console.log(p.id + ' preflight passed');
  }
  return { id, seed, parts, requests };
}
