import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { type Exception, ROOT, type Finding, hasException, isMain, report, today } from './lib.ts';

const ALLOWED = new Set([
  ...['MIT', 'MIT-0', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'ISC', 'BlueOak-1.0.0'],
]);

export interface ResolvedPackage {
  name: string;
  version: string;
  shipped: boolean;
  /** The SPDX expression; null when it is missing or unreadable. */
  licence: string | null;
}

/** An SPDX expression passes when one side of each OR, and both sides of each AND, are allowed. */
export function licenceAllowed(expression: string | null): boolean {
  if (expression === null) return false;
  const tokens = expression.match(/[()]|[^\s()]+/g) ?? [];
  let at = 0;
  const term = (): boolean => {
    const token = tokens[at++];
    if (token === '(') {
      const inner = either();
      return tokens[at++] === ')' && inner;
    }
    return token !== undefined && ALLOWED.has(token);
  };
  const both = (): boolean => {
    let ok = term();
    while (tokens[at] === 'AND') {
      at++;
      ok = term() && ok;
    }
    return ok;
  };
  const either = (): boolean => {
    let ok = both();
    while (tokens[at] === 'OR') {
      at++;
      ok = both() || ok;
    }
    return ok;
  };
  const ok = either();
  return ok && at === tokens.length;
}

export function checkLicences(
  packages: readonly ResolvedPackage[],
  exceptions: readonly Exception[],
  day: string,
): Finding[] {
  return packages
    .filter((p) => !licenceAllowed(p.licence))
    .filter((p) => p.shipped || !hasException(exceptions, p.name, p.version, day))
    .map((p) => ({
      rule: p.licence === null ? 'licence-missing' : 'licence-refused',
      file: `${p.name}@${p.version}`,
      note: `${p.licence ?? 'no licence stated'}, ${p.shipped ? 'shipped' : 'development only'}`,
    }));
}

type Deps = Record<string, string>;
interface Lockfile {
  importers: Record<string, Record<string, Record<string, { version: string }>>>;
  packages?: Record<string, { os?: string[]; cpu?: string[]; libc?: string[] }>;
  snapshots?: Record<string, { dependencies?: Deps; optionalDependencies?: Deps }>;
}

const bare = (key: string): string => key.replace(/\(.*$/, '');

/** Snapshot keys that a shipped package can reach. */
function shippedKeys(lock: Lockfile): Set<string> {
  const seen = new Set<string>();
  const visit = (name: string, version: string): void => {
    if (/^(link|workspace|file):/.test(version)) return;
    // An alias carries its own name in the version.
    const key = /^@?[^@(]+@/.test(version) ? version : `${name}@${version}`;
    if (seen.has(key)) return;
    seen.add(key);
    const snapshot = lock.snapshots?.[key];
    for (const [n, v] of Object.entries({ ...snapshot?.dependencies, ...snapshot?.optionalDependencies }))
      visit(n, v);
  };
  for (const importer of Object.values(lock.importers)) {
    for (const kind of ['dependencies', 'optionalDependencies']) {
      for (const [name, d] of Object.entries(importer[kind] ?? {})) visit(name, d.version);
    }
  }
  return new Set([...seen].map(bare));
}

function statedLicence(manifest: { license?: unknown; licenses?: unknown }): string | null {
  if (typeof manifest.license === 'string') return manifest.license;
  const old = manifest.licenses;
  if (Array.isArray(old) && old.length === 1) return (old[0] as { type?: string }).type ?? null;
  return null;
}

/** Every package of the lock file with its licence. One for another platform is left to the runner of that platform. */
export function resolvedPackages(root: string): ResolvedPackage[] {
  const lock = parse(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8')) as Lockfile;
  const store = join(root, 'node_modules', '.pnpm');
  const installed = new Map<string, string | null>();
  for (const dir of readdirSync(store)) {
    const modules = join(store, dir, 'node_modules');
    if (!existsSync(modules)) continue;
    const names = readdirSync(modules).flatMap((n) =>
      n.startsWith('@') ? readdirSync(join(modules, n)).map((m) => `${n}/${m}`) : [n],
    );
    for (const name of names) {
      const file = join(modules, name, 'package.json');
      if (!existsSync(file)) continue;
      const manifest = JSON.parse(readFileSync(file, 'utf8')) as {
        name: string;
        version: string;
        license?: unknown;
        licenses?: unknown;
      };
      installed.set(`${manifest.name}@${manifest.version}`, statedLicence(manifest));
    }
  }
  const shipped = shippedKeys(lock);
  return Object.entries(lock.packages ?? {}).flatMap(([key, entry]) => {
    const at = key.lastIndexOf('@');
    const known = installed.has(key);
    if (!known && (entry.os ?? entry.cpu ?? entry.libc) !== undefined) return [];
    return [
      {
        name: key.slice(0, at),
        version: key.slice(at + 1),
        shipped: shipped.has(key),
        licence: installed.get(key) ?? null,
      },
    ];
  });
}

if (isMain(import.meta.url)) {
  const exceptions = JSON.parse(
    readFileSync(join(ROOT, 'tools/licence-exceptions.json'), 'utf8'),
  ) as Exception[];
  report('check:licences', checkLicences(resolvedPackages(ROOT), exceptions, today()));
}
