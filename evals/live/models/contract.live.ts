// Runs the model contract against the real providers, in the workflow `live.yml` alone. It costs money.
import { Ledger } from './ledger.ts';
import { withKeys } from './keys.ts';
import { ROLES } from './lab.ts';
import { PARTS, passed, runAll, table } from './run.ts';

const cap = Number(process.env['XINU_LIVE_CAP_DOLLARS']);
if (!(cap > 0 && cap <= 5)) throw new Error('XINU_LIVE_CAP_DOLLARS must be more than 0 and at most 5');
const providers = withKeys(process.env, (line) => console.log(line));
const clean: (() => unknown)[] = [];
const tell = (line: string): void => console.error(line);
const ledger = new Ledger({ capMicro: cap * 1_000_000, warnMicro: cap * 800_000, warn: tell });
try {
  const owed = { parts: PARTS, roles: ROLES, quietMinutes: [] };
  const reports = await runAll({
    t: { after: (fn) => void clean.push(fn as () => unknown) },
    ...{ providers, ledger, ...owed },
    ...{ pause: () => Promise.resolve(), salt: `run ${Date.now()}`, tell },
  });
  console.log(table(reports));
  console.log(`\n${ledger.summary()}`);
  process.exitCode = passed(reports, { providers: providers.map((p) => p.spec), ...owed }) ? 0 : 1;
} finally {
  for (const fn of clean.reverse()) await fn();
}
