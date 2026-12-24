// Has each real provider count the fullest prefix once, in the workflow `live.yml` alone. It costs money.
import { keepLive, prefixFound } from '../../src/live-results.ts';
import { liveLab } from '../models/lab.ts';
import { Ledger } from '../models/ledger.ts';
import { PROVIDERS } from '../models/providers.ts';
import { type PrefixReport, countPrefix, mainOf, passed, table } from './count.ts';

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
const reports: PrefixReport[] = [];
// One ledger for all, so that they share the cap. One after the other: a process holds one daemon at a time.
const capMicro = cap * 1_000_000;
const ledger = new Ledger({ capMicro, warnMicro: capMicro * 0.8, warn: (line) => console.error(line) });
for (const { spec, key } of providers) {
  const clean: (() => unknown)[] = [];
  try {
    const lab = await liveLab({ after: (fn) => void clean.push(fn as () => unknown) }, { spec, key, ledger });
    reports.push(await countPrefix(lab, mainOf(lab)));
  } catch (e) {
    // The name alone: a message could quote what a provider said.
    const trouble = e instanceof Error ? e.name : 'an unexpected error';
    reports.push({
      ...{ provider: spec.slug, model: 'none', estimate: 0, counted: null, costMicro: 0, trouble },
    });
  } finally {
    for (const fn of clean.reverse()) await fn();
  }
}
console.log(table(reports));
keepLive('prefix', prefixFound(reports), startedAt);
console.log(ledger.summary());
process.exitCode = !ledger.full && reports.every(passed) ? 0 : 1;
