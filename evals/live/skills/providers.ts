import { liveLab } from '../models/lab.ts';
import { Ledger } from '../models/ledger.ts';
import { PROVIDERS } from '../models/providers.ts';
import { type FindReport, table } from './find.ts';

type Lab = Awaited<ReturnType<typeof liveLab>>;
type Main = NonNullable<Lab['roles']['main']>;

/** Asks the main model of each provider, prints the table, and ends with 1 when one of them does not pass. */
export async function askProviders(
  ask: (lab: Lab, main: Main) => Promise<FindReport>,
  passed: (r: FindReport) => boolean,
): Promise<void> {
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
  const reports: FindReport[] = [];
  // One after the other: a process holds one daemon at a time.
  for (const { spec, key } of providers) {
    const clean: (() => unknown)[] = [];
    const share = Math.floor((cap * 1_000_000) / providers.length);
    try {
      const ledger = new Ledger({ capMicro: share, warnMicro: share * 0.8, warn });
      const lab = await liveLab(
        { after: (fn) => void clean.push(fn as () => unknown) },
        { spec, key, ledger },
      );
      const { main } = lab.roles;
      if (main === undefined) throw new Error('no main model');
      reports.push(await ask(lab, main));
    } catch (e) {
      // The name alone: a message could quote what a provider said.
      const trouble = e instanceof Error ? e.name : 'an unexpected error';
      reports.push({
        ...{
          provider: spec.slug,
          model: 'none',
          asked: 0,
          right: 0,
          meant: 0,
          another: 0,
          quiet: 0,
          none: 0,
        },
        ...{ costMicro: 0, trouble },
      });
    } finally {
      for (const fn of clean.reverse()) await fn();
    }
  }
  console.log(table(reports, passed));
  process.exitCode = reports.every(passed) ? 0 : 1;
}
