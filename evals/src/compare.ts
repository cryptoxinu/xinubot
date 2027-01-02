// `pnpm evals:compare <a.json> <b.json>`: what became better and what worse from a to b.
import { parseArgs } from 'node:util';
import { isMain } from '../../tools/src/lib.ts';
import { readResults } from './runner.ts';
import { type Results, changeOf, sameTest } from './table.ts';

export interface Compared {
  id: string;
  from: number | null;
  to: number | null;
  change: 'better' | 'worse' | 'same' | 'missing' | 'other test';
}
/** Throws when the two did not run on the same fixtures: then a difference says nothing about the code. */
export function compare(a: Results, b: Results): Compared[] {
  if (a.fixtures !== b.fixtures)
    throw new Error('the two ran on different fixtures, so they are not compared');
  const ids = [...new Set([...a.metrics, ...b.metrics].map((m) => m.id))];
  return ids.flatMap((id): Compared[] => {
    const [then, now] = [a, b].map((r) => r.metrics.find((m) => m.id === id));
    const [from, to] = [then?.value ?? null, now?.value ?? null];
    if (from === null && to === null) return [];
    if (then === undefined || now === undefined || from === null || to === null)
      return [{ id, from, to, change: 'missing' }];
    if (!sameTest(now, then)) return [{ id, from, to, change: 'other test' }];
    const { change } = changeOf(now, then);
    return [{ id, from, to, change: change === 'none' ? 'missing' : change }];
  });
}

if (isMain(import.meta.url)) {
  try {
    const [a = '', b = ''] = parseArgs({ allowPositionals: true }).positionals;
    const [from, to] = [readResults(a), readResults(b)];
    if (from === null || to === null) throw new Error('give two files of results');
    const all = compare(from, to);
    for (const c of all) console.log(`${c.change.padEnd(11)}${c.id}: ${c.from ?? '–'} -> ${c.to ?? '–'}`);
    const gate = to.metrics.some((m) => m.status === 'fail');
    process.exitCode = gate || all.some((c) => c.change === 'worse') ? 1 : 0;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 2;
  }
}
