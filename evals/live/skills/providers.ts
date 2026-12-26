import { type Load, estimate } from '../../src/live.ts';
import { liveLab } from '../models/lab.ts';
import { Ledger } from '../models/ledger.ts';
import { PROVIDERS } from '../models/providers.ts';
import { sharesOf } from './share.ts';

type Lab = Awaited<ReturnType<typeof liveLab>>;
type Main = NonNullable<Lab['roles']['main']>;

/** A suite that asks models: `none`: what is reported of a provider that could not be asked at all. */
export interface LiveSuite<R> {
  /** What one provider is sent in this run, so that its cost is said before anything leaves. */
  load: Load;
  ask: (lab: Lab, main: Main) => Promise<R>;
  passed: (r: R) => boolean;
  table: (reports: readonly R[]) => string;
  none: (o: { provider: string; model: string; costMicro: number; trouble: string }) => R;
}

/** The provider that `XINU_LIVE_ONLY` names, or all of them. */
export function chosen(only: string | undefined) {
  if (only === undefined || only === '' || only === 'all') return PROVIDERS;
  const found = PROVIDERS.filter((p) => p.slug === only);
  if (found.length === 0) throw new Error(`XINU_LIVE_ONLY names no provider: ${only}`);
  return found;
}

/**
 * Asks the main model of each provider that was chosen, prints the table, and ends with 1 when one of them does not
 * pass. Before the first request it says what the run costs about, and it sends none when that is over the cap.
 */
export async function askProviders<R>({ load, ask, passed, table, none }: LiveSuite<R>): Promise<R[]> {
  const cap = Number(process.env['XINU_LIVE_CAP_DOLLARS']);
  if (!(cap > 0 && cap <= 5)) throw new Error('XINU_LIVE_CAP_DOLLARS must be more than 0 and at most 5');
  const wanted = chosen(process.env['XINU_LIVE_ONLY']);
  const keys = new Map(
    PROVIDERS.map(({ slug }) => {
      const name = `XINU_LIVE_${slug.toUpperCase()}_KEY`;
      const key = process.env[name] ?? '';
      // Read once; nothing that starts later finds it.
      delete process.env[name];
      return [slug, { name, key }];
    }),
  );
  const costs = estimate(load).filter((e) => wanted.some((p) => p.slug === e.provider));
  for (const { provider, dollars } of costs)
    console.log(
      `${provider}: ${load.requests} requests at most, ${dollars === null ? 'price not known here' : `about ${dollars.toFixed(2)} dollars`}`,
    );
  const shares = sharesOf(cap, costs);
  const providers = wanted.map((spec) => {
    const { name, key } = keys.get(spec.slug) ?? { name: spec.slug, key: '' };
    if (key === '') throw new Error(`the environment "live" has no secret ${name}`);
    return { spec, key };
  });
  const warn = (line: string): void => console.error(line);
  const reports: R[] = [];
  // One after the other: a process holds one daemon at a time.
  for (const { spec, key } of providers) {
    const clean: (() => unknown)[] = [];
    const share = shares.get(spec.slug) ?? 0;
    // Its share is its own: what one leaves over, or spends before it breaks off, moves nobody else's.
    const ledger = new Ledger({ capMicro: share, warnMicro: share * 0.8, warn });
    try {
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
      reports.push(none({ provider: spec.slug, model: 'none', costMicro: ledger.spentMicro, trouble }));
    } finally {
      for (const fn of clean.reverse()) await fn();
    }
  }
  console.log(table(reports));
  // Another suite of the same process may have failed before.
  if (!reports.every(passed)) process.exitCode = 1;
  return reports;
}
