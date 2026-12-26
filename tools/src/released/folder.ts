import { createHash } from 'node:crypto';
import { existsSync, globSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { shippedMigrations } from '../../../daemon/src/store/migrate.ts';
import { readRaw } from '../../../proto/src/schema.ts';
import { PROTOCOL } from '../../../proto/src/wire.ts';
import type { KeptMigration } from './migrations.ts';
import type { KeptProtocol } from './proto-diff.ts';

/** What a release leaves behind in `releases/<version>/` (R-566). All of it is made once and never again. */
export const INSTALLATION = 'installation.xkeep';
export const MADE_FROM = 'made-from.json';
export const LISTS = ['proto.json', 'migrations.json', 'recipes.json'] as const;
export const KEPT = [INSTALLATION, ...LISTS] as const;

export interface MadeFrom {
  commit: string;
  /** What the release was built from, so that a kept installation of another state is found. */
  sources: Record<string, string>;
  /** The digests of the files beside this one. */
  files: Record<string, string>;
}

const SOURCES = ['daemon/src', 'proto/schema', 'recipes'] as const;
const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

export const digestOf = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');

/** The path and the digest of each file of a folder. */
export function filesOf(root: string, folder: string): Record<string, string> {
  const paths = globSync('**/*', { cwd: join(root, folder) })
    .filter((p) => !p.endsWith('.DS_Store') && statSync(join(root, folder, p)).isFile())
    .sort();
  return Object.fromEntries(paths.map((p) => [p, digestOf(readFileSync(join(root, folder, p)))]));
}

const partsOf = (version: string): number[] => (VERSION.exec(version) ?? []).slice(1).map(Number);
/** The newest first. */
export function byVersion(a: string, b: string): number {
  const [x, y] = [partsOf(a), partsOf(b)];
  const at = x.findIndex((n, i) => n !== y[i]);
  return at < 0 ? 0 : (y[at] ?? 0) - (x[at] ?? 0);
}

export const releasesIn = (root: string): string[] =>
  existsSync(join(root, 'releases'))
    ? readdirSync(join(root, 'releases'))
        .filter((name) => VERSION.test(name))
        .sort(byVersion)
    : [];

export const protocolNow = (root: string): KeptProtocol => ({
  protocol: { ...PROTOCOL },
  files: readRaw(root),
});
export const migrationsNow = (root: string): KeptMigration[] =>
  shippedMigrations(join(root, 'daemon/src/store/migrations')).map(({ version, name, sql }) => ({
    ...{ version, name, digest: digestOf(sql) },
  }));

/** Everything that a release leaves behind, by its name. The installation is made by the tests of the daemon. */
export function filesOfRelease(root: string, commit: string, installation: Buffer): Map<string, Buffer> {
  const text = (v: unknown): Buffer => Buffer.from(`${JSON.stringify(v, null, 1)}\n`);
  const files = new Map([
    [INSTALLATION, installation],
    ['proto.json', text(protocolNow(root))],
    ['migrations.json', text(migrationsNow(root))],
    ['recipes.json', text(filesOf(root, 'recipes'))],
  ]);
  const madeFrom: MadeFrom = {
    commit,
    sources: Object.fromEntries(SOURCES.map((s) => [s, digestOf(JSON.stringify(filesOf(root, s)))])),
    files: Object.fromEntries([...files].map(([name, bytes]) => [name, digestOf(bytes)])),
  };
  return files.set(MADE_FROM, text(madeFrom));
}
