import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Exception, ROOT, type Finding, hasException, isMain, report, today } from './lib.ts';

interface Audit {
  advisories?: Record<
    string,
    { module_name: string; severity: string; title?: string; findings: { version: string }[] }
  >;
  error?: unknown;
}

/** High and critical advisories of shipped packages without a live exception. */
export function checkAudit(output: string, exceptions: readonly Exception[], day: string): Finding[] {
  const audit = JSON.parse(output) as Audit;
  // An answer without the list is a failed audit, and a failed audit is not a clean one.
  if (audit.advisories === undefined) throw new Error('the audit gave no list of advisories');
  return Object.entries(audit.advisories)
    .filter(([, a]) => a.severity === 'high' || a.severity === 'critical')
    .flatMap(([id, a]) =>
      a.findings
        .filter((f) => !hasException(exceptions, a.module_name, f.version, day))
        .map((f) => ({
          rule: `vulnerability-${a.severity}`,
          file: `${a.module_name}@${f.version}`,
          note: id,
        })),
    );
}

/** What GitHub says of one published fault of the relay's maker. */
interface MakersAdvisory {
  ghsa_id: string;
  severity: string | null;
  vulnerabilities:
    { package: { name: string }; vulnerable_version_range: string; patched_versions: string }[] | null;
}

/** The stock relay that the image holds. */
export function relayVersion(dockerfile: string): string {
  const version = /^ARG VERSION=(\d+\.\d+\.\d+)$/m.exec(dockerfile)?.[1];
  if (version === undefined) throw new Error('relay/Dockerfile names no version of the relay');
  return version;
}

/** The library of the link in both apps and in `xinu-link`, with what it is made of. */
export function linkVersions(manifest: string): { ffi: string; iroh: string; noq: string } {
  const [, ffi, iroh, noq] =
    /iroh-ffi (\d+\.\d+\.\d+) \(iroh (\d+\.\d+\.\d+), noq (\d+\.\d+\.\d+)\)/.exec(manifest) ?? [];
  if (ffi === undefined || iroh === undefined || noq === undefined)
    throw new Error('the package XinuLink does not say which version of the library it has');
  return { ffi, iroh, noq };
}

function compare(a: string, b: string): number {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) {
    const difference = (x?.[i] ?? 0) - (y?.[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** Whether a version is in a range such as `>= 0.91.0, <= 1.4.1`. One that cannot be read holds every version. */
function inRange(version: string, range: string, patched: string): boolean {
  const limits = range
    .split(',')
    .map((part) => /^(<=|>=|<|>|=)\s*(\d+(?:\.\d+){0,2})$/.exec(part.trim())?.slice(1) ?? []);
  // The maker also writes a range without an end; the version that repaired it is the end then.
  const ends = limits.some(([sign = '>']) => !sign.startsWith('>'));
  const repaired = /^\d+(?:\.\d+){0,2}$/.exec(patched.trim())?.[0];
  if (!ends && repaired !== undefined) limits.push(['<', repaired]);
  return limits.every(([sign, bound]) => {
    if (sign === undefined || bound === undefined) return true;
    const order = compare(version, bound);
    if (order === 0) return sign.includes('=');
    return sign.startsWith(order < 0 ? '<' : '>');
  });
}

/**
 * High and critical faults that the maker published about this version of the relay or the library (SEC-356). The public
 * lists of advisories for packages do not have them. The maker gives all packages of a repository one version.
 */
export function checkMaker(
  name: string,
  answer: string,
  version: string,
  exceptions: readonly Exception[],
  day: string,
): Finding[] {
  const list = JSON.parse(answer) as MakersAdvisory[];
  if (!Array.isArray(list)) throw new Error("the maker's repository gave no list of advisories");
  return list
    .filter((a) => a.severity !== 'low' && a.severity !== 'medium')
    .filter((a) =>
      (a.vulnerabilities ?? []).some((v) => inRange(version, v.vulnerable_version_range, v.patched_versions)),
    )
    .filter(() => !hasException(exceptions, name, version, day))
    .map((a) => ({
      rule: `vulnerability-${a.severity ?? 'unrated'}`,
      file: `${name}@${version}`,
      note: a.ghsa_id,
    }));
}

/** The list of one of its repositories. A run at GitHub has a token, since many machines share one address and its limit. */
async function makersAdvisories(repository: string): Promise<string> {
  const token = process.env['GITHUB_TOKEN'] ?? '';
  const answer = await fetch(
    `https://api.github.com/repos/n0-computer/${repository}/security-advisories?state=published&per_page=100`,
    {
      headers: {
        accept: 'application/vnd.github+json',
        ...(token === '' ? {} : { authorization: `Bearer ${token}` }),
      },
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!answer.ok) throw new Error(`the advisories of ${repository} were not given: ${String(answer.status)}`);
  return answer.text();
}

/** The notices of each repository of the makers, as GitHub gave them. */
export type MakersAnswers = Readonly<Record<'iroh' | 'noq' | 'iroh-ffi', string>>;

/** Our relay, and the library with what it is made of. */
export interface MakersVersions {
  readonly relay: string;
  readonly ffi: string;
  readonly iroh: string;
  readonly noq: string;
}

export const makersVersions = (read: (path: string) => string): MakersVersions => ({
  relay: relayVersion(read('relay/Dockerfile')),
  ...linkVersions(read('apps/shared/Packages/XinuLink/Package.swift')),
});

export async function makersAnswers(): Promise<MakersAnswers> {
  const [iroh, noq, ffi] = await Promise.all([
    makersAdvisories('iroh'),
    makersAdvisories('noq'),
    makersAdvisories('iroh-ffi'),
  ]);
  return { iroh, noq, 'iroh-ffi': ffi };
}

/** What the makers published about our relay and about the library, each at the version that we have. */
export const checkMakers = (
  given: MakersAnswers,
  have: MakersVersions,
  exceptions: readonly Exception[],
  day: string,
): Finding[] => [
  ...checkMaker('iroh-relay', given.iroh, have.relay, exceptions, day),
  ...checkMaker('iroh', given.iroh, have.iroh, exceptions, day),
  ...checkMaker('noq', given.noq, have.noq, exceptions, day),
  ...checkMaker('iroh-ffi', given['iroh-ffi'], have.ffi, exceptions, day),
];

if (isMain(import.meta.url)) {
  const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
  const exceptions = JSON.parse(read('tools/vuln-exceptions.json')) as Exception[];
  const run = spawnSync('pnpm', ['audit', '--prod', '--json'], { cwd: ROOT, encoding: 'utf8' });
  report('check:vulns', [
    ...checkAudit(run.stdout, exceptions, today()),
    ...checkMakers(await makersAnswers(), makersVersions(read), exceptions, today()),
  ]);
}
