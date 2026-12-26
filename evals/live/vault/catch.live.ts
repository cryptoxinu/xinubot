// Has real models answer the hard messages of the vault's intake, in the workflow `live.yml` alone. It costs money.
import { liveLab } from '../models/lab.ts';
import { Ledger } from '../models/ledger.ts';
import { PROVIDERS } from '../models/providers.ts';
import { type CatchReport, passed, playCatch, table } from './catch.ts';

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
const warn = (line: string): void => console.error(line);
const reports: CatchReport[] = [];
let spent = 0;
// One after the other, as a process holds one daemon at a time, and the dearest one last.
for (const { spec, key } of providers.toReversed()) {
  const clean: (() => unknown)[] = [];
  // What one leaves over the next ones have as well.
  const share = Math.floor((cap * 1_000_000 - spent) / (providers.length - reports.length));
  try {
    const ledger = new Ledger({ capMicro: share, warnMicro: share * 0.8, warn });
    const lab = await liveLab({ after: (fn) => void clean.push(fn as () => unknown) }, { spec, key, ledger });
    const { main } = lab.roles;
    if (main === undefined) throw new Error('no main model');
    reports.push(await playCatch(lab, main));
  } catch (e) {
    // The name alone: a message could quote what a provider said.
    const trouble = e instanceof Error ? e.name : 'an unexpected error';
    reports.push({
      ...{
        provider: spec.slug,
        model: 'none',
        asked: 0,
        messages: 0,
        values: 0,
        clean: 0,
        costMicro: 0,
        trouble,
      },
      ...{ missed: { before: [], after: [] }, wrong: { before: [], after: [] } },
    });
  } finally {
    spent += reports.at(-1)?.costMicro ?? 0;
    for (const fn of clean.reverse()) await fn();
  }
}
console.log(table(reports));
process.exitCode = reports.every(passed) ? 0 : 1;
