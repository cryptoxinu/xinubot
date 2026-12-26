// Lets the writing model of each provider write the invented messages in the voices that ship, in the workflow `live.yml`
// alone. It costs money: 32 messages and their revisions, about 0.40 dollars at the prices of a strong model.
import { withKeys } from '../models/keys.ts';
import { liveLab } from '../models/lab.ts';
import { Ledger } from '../models/ledger.ts';
import { type StyleReport, passed, table, writeAll } from './drafts.ts';

const cap = Number(process.env['XINU_LIVE_CAP_DOLLARS']);
if (!(cap > 0 && cap <= 5)) throw new Error('XINU_LIVE_CAP_DOLLARS must be more than 0 and at most 5');
const warn = (line: string): void => console.error(line);
const providers = withKeys(process.env, warn);
const reports: StyleReport[] = [];
// One after the other: a process holds one daemon at a time.
for (const { spec, key } of providers) {
  const clean: (() => unknown)[] = [];
  const share = Math.floor((cap * 1_000_000) / providers.length);
  try {
    const ledger = new Ledger({ capMicro: share, warnMicro: share * 0.8, warn });
    const lab = await liveLab({ after: (fn) => void clean.push(fn as () => unknown) }, { spec, key, ledger });
    const model = lab.roles.writing ?? lab.roles.main;
    if (model === undefined) throw new Error('no model that writes');
    reports.push(await writeAll(lab, model));
  } catch (e) {
    // The name alone: a message could quote what a provider said.
    const trouble = e instanceof Error ? e.name : 'an unexpected error';
    reports.push({
      ...{ provider: spec.slug, model: 'none', asked: 0, first: 0, clean: 0, invented: 0, followed: 0 },
      ...{ corrected: 0, costMicro: 0, misses: [], trouble },
    });
  } finally {
    for (const fn of clean.reverse()) await fn();
  }
}
console.log(table(reports));
process.exitCode = reports.every(passed) ? 0 : 1;
