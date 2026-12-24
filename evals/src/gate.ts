// `pnpm evals:gate --phase <n> [--host <folder>]`: whether every budget of a phase was measured and is met.
import { globSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { isMain } from '../../tools/src/lib.ts';
import { type Metric, type Place, gaps } from './metrics.ts';
import { OUT, readResults } from './runner.ts';

/**
 * One line for each gap. The numbers of the host say something about the owner's own computer, so of those only pass or
 * fail is ever printed (rule 16).
 */
export function verdict(metrics: readonly Metric[], phase: number, places: readonly Place[]): string[] {
  return gaps(metrics, phase, places).map((m) => {
    if (m.place === 'host') return `${m.id}: ${m.status === 'fail' ? 'fail' : 'not measured'}`;
    return `${m.id}: ${m.status === 'fail' ? `fail, ${m.value} ${m.unit}` : `not measured (${m.reason ?? ''})`}`;
  });
}

function main(): number {
  const { values } = parseArgs({ options: { phase: { type: 'string' }, host: { type: 'string' } } });
  const phase = Number(values.phase);
  if (!(phase >= 1 && phase <= 6)) throw new Error('give --phase, 1 to 6');
  const ci = readResults(join(OUT, 'metrics.json'));
  if (ci === null) throw new Error('there is no evals/out/metrics.json; run `pnpm evals` first');
  let metrics = ci.metrics;
  const places: Place[] = ['ci'];
  if (values.host !== undefined) {
    const folder = resolve(values.host);
    const last = globSync('host-20*.json', { cwd: folder }).sort().at(-1);
    const host = last === undefined ? null : readResults(join(folder, last));
    if (host === null) throw new Error('that folder has no result of `pnpm host:measure`');
    metrics = [
      ...metrics.filter((m) => m.place !== 'host'),
      ...host.metrics.filter((m) => m.place === 'host'),
    ];
    places.push('host');
  }
  const wrong = verdict(metrics, phase, places);
  for (const line of wrong) console.error(line);
  console.log(
    wrong.length === 0 ? `phase ${phase}: every gate is met` : `phase ${phase}: ${wrong.length} gap(s)`,
  );
  return wrong.length === 0 ? 0 : 1;
}

if (isMain(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 2;
  }
}
