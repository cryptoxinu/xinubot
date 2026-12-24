// Lets the background model of each provider read the invented lines of `evals/memory`, in the workflow `live.yml` alone.
// It costs money: about 550 requests of 1,500 tokens for each provider, or with `XINU_LIVE_SUITES=said,keep` about 250.
import { passed, table } from '../../memory/measures.ts';
import { PROVIDERS } from '../models/providers.ts';
import { type KeepReport, type Suite, playKeep } from './keep.ts';

const cap = Number(process.env['XINU_LIVE_CAP_DOLLARS']);
if (!(cap > 0 && cap <= 5)) throw new Error('XINU_LIVE_CAP_DOLLARS must be more than 0 and at most 5');
const suites = (process.env['XINU_LIVE_SUITES'] ?? 'said,keep,scope').split(',') as Suite[];
const providers = PROVIDERS.map((spec) => {
  const name = `XINU_LIVE_${spec.slug.toUpperCase()}_KEY`;
  const key = process.env[name] ?? '';
  // Read once; nothing that starts later finds it.
  delete process.env[name];
  if (key === '') throw new Error(`the environment "live" has no secret ${name}`);
  return { spec, key };
});
const reports: KeepReport[] = [];
// One after the other: a process holds one daemon at a time.
for (const { spec, key } of providers) {
  const clean: (() => unknown)[] = [];
  try {
    const capMicro = Math.floor((cap * 1_000_000) / providers.length);
    reports.push(
      await playKeep(
        { after: (fn) => void clean.push(fn as () => unknown) },
        { spec, key, capMicro, suites, seed: 7 },
      ),
    );
  } catch (e) {
    // The name alone: a message could quote what a provider said.
    const trouble = e instanceof Error ? e.name : 'an unexpected error';
    reports.push({ provider: spec.slug, model: 'none', figures: [], requests: 0, costMicro: 0, trouble });
  } finally {
    for (const fn of clean.reverse()) await fn();
  }
}
for (const r of reports) {
  const cost = (r.costMicro / 1_000_000).toFixed(4);
  console.log(`\n${r.provider}, ${r.model}: ${r.requests} requests, ${cost} dollars at most`);
  console.log(
    [table(r.figures), ...(r.trouble === undefined ? [] : [`unfinished: ${r.trouble}`])].join('\n'),
  );
}
process.exitCode = reports.every((r) => r.trouble === undefined && r.figures.every(passed)) ? 0 : 1;
