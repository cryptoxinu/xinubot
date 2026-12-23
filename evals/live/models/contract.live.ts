// Runs the model contract against the real providers, in the workflow `live.yml` alone. It costs money.
import { Ledger } from './ledger.ts';
import { PROVIDERS } from './providers.ts';
import { ROLES } from './lab.ts';
import { PARTS, passed, runAll, table } from './run.ts';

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
const clean: (() => unknown)[] = [];
const tell = (line: string): void => console.error(line);
const ledger = new Ledger({ capMicro: cap * 1_000_000, warnMicro: cap * 800_000, warn: tell });
try {
  const reports = await runAll({
    t: { after: (fn) => void clean.push(fn as () => unknown) },
    ...{ providers, ledger, parts: PARTS, roles: ROLES, quietMinutes: [] },
    ...{ pause: () => Promise.resolve(), salt: `run ${Date.now()}`, tell },
  });
  console.log(table(reports));
  console.log(`\n${ledger.requests} requests, ${(ledger.spentMicro / 1_000_000).toFixed(4)} dollars at most`);
  process.exitCode = passed(reports, { providers: PROVIDERS, parts: PARTS, roles: ROLES }) ? 0 : 1;
} finally {
  for (const fn of clean.reverse()) await fn();
}
