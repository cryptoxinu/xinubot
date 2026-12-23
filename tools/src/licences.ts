import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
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

/** The two kinds of name in an SPDX expression. Only a licence may end in a plus, for "or later". */
const LICENCE_ID = /^[A-Za-z0-9][A-Za-z0-9.-]*\+?$/;
const EXCEPTION_ID = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;

/**
 * Whether an SPDX expression can be met with allowed licences alone: one side of each OR, both sides of each AND.
 * Null when it is missing or is no valid expression.
 */
export function licenceAllowed(expression: string | null): boolean | null {
  const tokens = expression?.match(/[()]|[^\s()]+/g) ?? [];
  let at = 0;
  let valid = tokens.length > 0;
  const word = (form: RegExp): string | null => {
    const token = tokens[at++];
    if (token !== undefined && form.test(token) && !/^(AND|OR|WITH)$/.test(token)) return token;
    valid = false;
    return null;
  };
  const term = (): boolean => {
    if (tokens[at] === '(') {
      at++;
      const inner = either();
      if (tokens[at++] !== ')') valid = false;
      return inner;
    }
    const licence = word(LICENCE_ID);
    if (tokens[at] !== 'WITH') return licence !== null && ALLOWED.has(licence);
    // No exception to a licence is on the list, so an expression with one is refused, not unreadable.
    at++;
    word(EXCEPTION_ID);
    return false;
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
  return valid && at === tokens.length ? ok : null;
}

export function checkLicences(
  packages: readonly ResolvedPackage[],
  exceptions: readonly Exception[],
  day: string,
): Finding[] {
  return packages.flatMap((p) => {
    const allowed = licenceAllowed(p.licence);
    const file = `${p.name}@${p.version}`;
    const kind = p.shipped ? 'shipped' : 'development only';
    if (allowed === null) return [{ rule: 'licence-missing', file, note: kind }];
    if (allowed || (!p.shipped && hasException(exceptions, p.name, p.version, day))) return [];
    return [{ rule: 'licence-refused', file, note: `${p.licence}, ${kind}` }];
  });
}

type Deps = Record<string, string>;
interface LockedPackage {
  resolution: { integrity?: string };
  os?: string[];
  cpu?: string[];
  libc?: string[];
}
interface Lockfile {
  importers: Record<string, Record<string, Record<string, { version: string }>>>;
  packages?: Record<string, LockedPackage>;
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

const readLock = (root: string): Lockfile =>
  parse(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8')) as Lockfile;
const forOnePlatform = (p: LockedPackage): boolean => (p.os ?? p.cpu ?? p.libc) !== undefined;

/** Licences by package and version, as the installed manifests state them. */
function installedLicences(root: string): Map<string, string | null> {
  const store = join(root, 'node_modules', '.pnpm');
  const found = new Map<string, string | null>();
  for (const dir of readdirSync(store)) {
    const modules = join(store, dir, 'node_modules');
    if (!existsSync(modules)) continue;
    const names = readdirSync(modules).flatMap((n) =>
      n.startsWith('@') ? readdirSync(join(modules, n)).map((m) => `${n}/${m}`) : [n],
    );
    for (const name of names) {
      const file = join(modules, name, 'package.json');
      if (!existsSync(file)) continue;
      const manifest = JSON.parse(readFileSync(file, 'utf8')) as Manifest;
      found.set(`${manifest.name}@${manifest.version}`, statedLicence(manifest));
    }
  }
  return found;
}

interface Manifest {
  name: string;
  version: string;
  license?: unknown;
  licenses?: unknown;
}

/** What `--record` read from the archive of a package that installs on one platform only. */
export type Recorded = Record<string, { integrity: string; licence: string | null }>;

/**
 * Every package of the lock file with its licence. One for another platform is not installed here, so its licence comes
 * from the record, which counts only for the same archive digest. Without either, the licence is missing.
 */
export function resolvedPackages(root: string, recorded: Recorded): ResolvedPackage[] {
  const lock = readLock(root);
  const installed = installedLicences(root);
  const shipped = shippedKeys(lock);
  return Object.entries(lock.packages ?? {}).map(([key, entry]) => {
    const at = key.lastIndexOf('@');
    const record = recorded[key];
    const known =
      record !== undefined && record.integrity === entry.resolution.integrity ? record.licence : null;
    return {
      name: key.slice(0, at),
      version: key.slice(at + 1),
      shipped: shipped.has(key),
      licence: installed.get(key) ?? known,
    };
  });
}

/** Reads the licence of each one-platform package from its archive, checked against the digest in the lock file. */
async function record(root: string): Promise<Recorded> {
  const found: Recorded = {};
  for (const [key, entry] of Object.entries(readLock(root).packages ?? {})) {
    if (!forOnePlatform(entry)) continue;
    const at = key.lastIndexOf('@');
    const name = key.slice(0, at);
    const file = `${name.replace(/^.*\//, '')}-${key.slice(at + 1)}.tgz`;
    const answer = await fetch(`https://registry.npmjs.org/${name}/-/${file}`, {
      signal: AbortSignal.timeout(120_000),
    });
    if (!answer.ok) throw new Error(`${key}: the registry answered ${answer.status}`);
    const archive = Buffer.from(await answer.arrayBuffer());
    const integrity = `sha512-${createHash('sha512').update(archive).digest('base64')}`;
    if (integrity !== entry.resolution.integrity) throw new Error(`${key}: the archive has another digest`);
    const manifest = execFileSync('tar', ['-xzOf', '-', 'package/package.json'], { input: archive });
    found[key] = { integrity, licence: statedLicence(JSON.parse(manifest.toString('utf8')) as Manifest) };
  }
  return found;
}

const RECORD = 'tools/platform-licences.json';
export const loadRecorded = (root: string): Recorded =>
  JSON.parse(readFileSync(join(root, RECORD), 'utf8')) as Recorded;

if (isMain(import.meta.url)) {
  if (process.argv.includes('--record')) {
    writeFileSync(join(ROOT, RECORD), `${JSON.stringify(await record(ROOT), null, 2)}\n`);
  }
  const exceptions = JSON.parse(
    readFileSync(join(ROOT, 'tools/licence-exceptions.json'), 'utf8'),
  ) as Exception[];
  report('check:licences', checkLicences(resolvedPackages(ROOT, loadRecorded(ROOT)), exceptions, today()));
}
