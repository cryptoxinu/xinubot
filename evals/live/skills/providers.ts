import { liveLab } from '../models/lab.ts';
import { Ledger } from '../models/ledger.ts';
import { PROVIDERS } from '../models/providers.ts';

type Lab = Awaited<ReturnType<typeof liveLab>>;
type Main = NonNullable<Lab['roles']['main']>;

/** A suite that asks models: `none`: what is reported of a provider that could not be asked at all. */
export interface LiveSuite<R> {
  ask: (lab: Lab, main: Main) => Promise<R>;
  passed: (r: R) => boolean;
  table: (reports: readonly R[]) => string;
  none: (o: { provider: string; model: string; costMicro: number; trouble: string }) => R;
}

/** Asks the main model of each provider, prints the table, and ends with 1 when one of them does not pass. */
export async function askProviders<R>({ ask, passed, table, none }: LiveSuite<R>): Promise<void> {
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
  const reports: R[] = [];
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
      reports.push(none({ provider: spec.slug, model: 'none', costMicro: 0, trouble }));
    } finally {
      for (const fn of clean.reverse()) await fn();
    }
  }
  console.log(table(reports));
  // Another suite of the same process may have failed before.
  if (!reports.every(passed)) process.exitCode = 1;
}
