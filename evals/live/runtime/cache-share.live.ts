// Plays the ten-turn trace of the agent loop on the real providers, in the workflow `live.yml` alone. It costs money.
import { keepLive, sharesFound } from '../../src/live-results.ts';
import { PROVIDERS } from '../models/providers.ts';
import { type TraceReport, passedAll, playTrace, table } from './trace.ts';

const cap = Number(process.env['XINU_LIVE_CAP_DOLLARS']);
if (!(cap > 0 && cap <= 5)) throw new Error('XINU_LIVE_CAP_DOLLARS must be more than 0 and at most 5');
const providers = PROVIDERS.map((spec) => {
  const name = `XINU_LIVE_${spec.slug.toUpperCase()}_KEY`;
  const key = process.env[name] ?? '';
  // Read once; nothing that starts later finds it.
  delete process.env[name];
  if (key === '') throw new Error(`the environment "live" has no secret ${name}`);
  return { spec, key };
});
const startedAt = new Date().toISOString();
const reports: TraceReport[] = [];
// One after the other: a process holds one daemon at a time.
for (const { spec, key } of providers) {
  const clean: (() => unknown)[] = [];
  try {
    const capMicro = Math.floor((cap * 1_000_000) / providers.length);
    reports.push(
      await playTrace({ after: (fn) => void clean.push(fn as () => unknown) }, { spec, key, capMicro }),
    );
  } catch (e) {
    // The name alone: a message could quote what a provider said.
    const trouble = e instanceof Error ? e.name : 'an unexpected error';
    reports.push({
      ...{ provider: spec.slug, model: 'none', verdict: 'incomplete', shares: [] },
      ...{ requests: 0, costMicro: 0, trouble },
    });
  } finally {
    for (const fn of clean.reverse()) await fn();
  }
}
console.log(table(reports));
keepLive('cache-share', sharesFound(reports), startedAt);
process.exitCode = passedAll(reports) ? 0 : 1;
