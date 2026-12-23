// Spike E1: asks the real providers what the model layer assumes about them. It costs money; see README.md.
import { execFile } from 'node:child_process';
import { realpathSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { XinuError } from '../../daemon/src/errors.ts';
import { ROLES, type Role } from '../../evals/live/models/lab.ts';
import { Ledger } from '../../evals/live/models/ledger.ts';
import { providersWith } from '../../evals/live/models/providers.ts';
import { PARTS, type Part, passed, runAll, table, words } from '../../evals/live/models/run.ts';

const SERVICE = 'xinu-spike-e1';
const { values: v } = parseArgs({
  options: {
    provider: { type: 'string', multiple: true },
    part: { type: 'string', multiple: true },
    role: { type: 'string', multiple: true },
    settings: { type: 'string' },
    cap: { type: 'string', default: '5' },
    quiet: { type: 'boolean', default: false },
    out: { type: 'string' },
    go: { type: 'boolean', default: false },
  },
});

function pick<T extends string>(what: string, all: readonly T[], given: string[] | undefined): T[] {
  for (const g of given ?? [])
    if (!all.includes(g as T)) throw new XinuError('invalid_argument', `${what} is one of ${all.join(', ')}`);
  return given === undefined ? [...all] : all.filter((a) => given.includes(a));
}
/** Straight from the Keychain into memory. macOS asks the owner whether this program may read it. */
async function keyOf(slug: string): Promise<string | null> {
  try {
    const args = ['find-generic-password', '-s', SERVICE, '-a', slug, '-w'];
    return (await promisify(execFile)('/usr/bin/security', args)).stdout.trim() || null;
  } catch {
    return null;
  }
}
/** The results stay out of the repository until a person has read them. */
function outFile(path: string): string {
  const full = resolve(path);
  const root = realpathSync(resolve(import.meta.dirname, '../..'));
  if (`${realpathSync(dirname(full))}${sep}`.startsWith(`${root}${sep}`))
    throw new XinuError('invalid_argument', 'give a file outside the repository');
  return full;
}

async function main(): Promise<number> {
  const cap = Number(v.cap);
  if (!(cap > 0 && cap <= 5)) throw new XinuError('invalid_argument', '--cap is more than 0 and at most 5 dollars');
  const out = v.out === undefined ? null : outFile(v.out);
  const specs = providersWith(v.settings);
  const slugs = pick('--provider', specs.map((s) => s.slug), v.provider); // prettier-ignore
  const parts: Part[] = pick('--part', PARTS, v.part);
  const roles: Role[] = pick('--role', ROLES, v.role);
  const chosen = specs.filter((s) => slugs.includes(s.slug));
  if (!v.go) {
    console.log(
      `Would ask ${slugs.join(', ')}: ${parts.join(', ')} on ${roles.join(', ')}, for at most ${cap} dollars.`,
    );
    console.log('Nothing was sent and no key was read. Add --go to start.');
    return 0;
  }
  const providers = await Promise.all(
    chosen.map(async (spec) => ({ spec, key: spec.auth === 'none' ? null : await keyOf(spec.slug) })),
  );
  const missing = providers.filter((p) => p.spec.auth !== 'none' && p.key === null).map((p) => p.spec.slug);
  for (const slug of missing)
    console.error(`No key for ${slug}. Store one: security add-generic-password -s ${SERVICE} -a ${slug} -w`);
  const ready = providers.filter((p) => !missing.includes(p.spec.slug));
  if (ready.length === 0) return 2;

  const clean: (() => unknown)[] = [];
  const tell = (line: string): void => console.error(line);
  const warnMicro = Math.min(4, cap * 0.8) * 1_000_000;
  const ledger = new Ledger({ capMicro: cap * 1_000_000, warnMicro, warn: tell });
  try {
    const startedAt = new Date().toISOString();
    const quietMinutes = v.quiet ? [4, 10] : [];
    const reports = await runAll({
      t: { after: (fn) => void clean.push(fn as () => unknown) },
      ...{ providers: ready, ledger, parts, roles, tell, salt: startedAt },
      quietMinutes,
      pause: (minutes) => {
        tell(`waiting ${minutes} quiet minutes`);
        return new Promise((done) => setTimeout(done, minutes * 60_000));
      },
    });
    const spent = Number((ledger.spentMicro / 1_000_000).toFixed(4));
    console.log(table(reports));
    console.log(`\n${ledger.summary()}. Compare both with each provider's usage page.`);
    if (missing.length > 0) console.log(`Not asked, for want of a key: ${missing.join(', ')}`);
    if (out !== null)
      writeFileSync(out, JSON.stringify({ startedAt, spent, assumedFree: { requests: ledger.assumedFree, micro: ledger.assumedFreeMicro }, missing, reports }, null, 2), { mode: 0o600 });
    return passed(reports, { providers: chosen, parts, roles, quietMinutes }) && missing.length === 0 ? 0 : 1;
  } finally {
    for (const fn of clean.reverse()) await fn();
  }
}
try {
  process.exitCode = await main();
} catch (e) {
  console.error(words(e));
  process.exitCode = 2;
}
