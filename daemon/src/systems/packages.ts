import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../errors.ts';
import { readTarGz } from '../runtime/claude-plan/install.ts';
import { type For, type PackageFetcher, TREE, type TreeEntry } from '../tools/packages/fetcher.ts';
import { NPM_SOURCE, isNpmName } from '../tools/packages/npm.ts';
import { StepFailed } from './failed.ts';
import { packageOf } from './manifest.ts';

/** One package of others with the digest of its file and the folders it goes into. */
export interface Pinned {
  name: string;
  version: string;
  integrity: string;
  /** The day it came out. */
  published: string;
  at: string[];
  /** The other name under which another package asks for it. */
  calledAs?: string;
}
/** More than this the sheet could not answer for. */
const MOST = 60;
/** Of one package when it is unpacked, so that a small file cannot become an endless one. */
const UNPACKED_BYTES = 200 * 1024 * 1024;
const MOST_FILES = 20_000;
const AT =
  /^(?:node_modules\/(?:@[\w.~-]+\/)?[\w~-][\w.~-]*)(?:\/node_modules\/(?:@[\w.~-]+\/)?[\w~-][\w.~-]*)*$/;

const isPinned = (v: unknown): v is Pinned => {
  if (typeof v !== 'object' || v === null) return false;
  const { name, version, integrity, published, at } = v as Record<string, unknown>;
  return (
    [name, version, integrity, published].every((x) => typeof x === 'string') &&
    isNpmName(String(name)) &&
    /^sha512-[A-Za-z\d+/]{86}==$/.test(String(integrity)) &&
    Array.isArray(at) &&
    at.length > 0 &&
    at.every((x) => typeof x === 'string' && AT.test(x))
  );
};
/** What `packages.json` names. One that is not as code writes it names nothing, and no step finds a package by it. */
export function pinnedIn(text: string | undefined): Pinned[] {
  if (text === undefined) return [];
  try {
    const all: unknown = JSON.parse(text);
    return Array.isArray(all) && all.length <= MOST && all.every(isPinned) ? all : [];
  } catch {
    return [];
  }
}

/**
 * Works out every file that these packages need, those that others bring included, from the lists of their source. Nothing
 * of a package is fetched here, so the owner is asked with all of it named and none of it has run (rule 3).
 */
export async function resolvePackages(
  fetcher: Pick<PackageFetcher, 'resolve'> | null,
  wishes: readonly string[],
  o: For,
): Promise<string> {
  if (fetcher === null) throw new XinuError('unsupported', 'no package can be looked up now');
  const wanted = wishes.flatMap((x) => {
    const p = packageOf(x);
    return p === null ? [] : [{ manager: 'npm' as const, name: p.name, spec: p.version }];
  });
  const { packages, young } = await fetcher.resolve(wanted, { ...o, has: () => false, python: null });
  if (young.length > 0)
    throw new XinuError(
      'policy_blocked',
      `came out less than 7 days ago, so nobody can know yet whether they are what they seem: ${young.join(', ')}. Name an older version`,
      { field: 'manifest.runtime.packages' },
    );
  if (packages.length > MOST)
    throw new XinuError(
      'invalid_argument',
      `${packages.length} packages would come with these, and a system has at most ${MOST}. Look for a smaller one, or write that part yourself`,
      { field: 'manifest.runtime.packages' },
    );
  const all = packages.map(({ name, version, integrity, published, at = [], calledAs }) => ({
    ...{ name, version, integrity, published, at: [...at].sort() },
    ...(calledAs === undefined ? {} : { calledAs }),
  }));
  all.sort((a, b) => ((a.at[0] ?? '') < (b.at[0] ?? '') ? -1 : 1));
  return packagesText(all);
}
/** The one form of `packages.json`. The vault knows it by this form (`vault/file-text.ts`). */
export const packagesText = (all: readonly Pinned[]): string => `${JSON.stringify(all, null, 1)}\n`;
/** Whether what stands there is what these wishes gave, so that another look at the source would tell nothing new. */
export function answersTo(text: string | undefined, wishes: readonly string[]): boolean {
  const at = new Map(pinnedIn(text).flatMap((p) => p.at.map((x) => [x, `${p.name}@${p.version}`] as const)));
  return wishes.length > 0 && wishes.every((x) => at.get(`node_modules/${packageOf(x)?.name ?? ''}`) === x);
}

/** Where the packages of a version lie, and which its own code may name. */
export interface Installed {
  folder: string;
  names: string[];
}
/** The marker that all of it was laid down. It is written last. */
const WHOLE = 'whole.json';

/** Lays the files of `packages.json` down once, checked and unpacked by the daemon, and nothing of them is started. */
export class PackageStore {
  readonly #root: string;
  readonly #fetcher: () => Pick<PackageFetcher, 'fetch'> | null;
  readonly #under = new Map<string, Promise<Installed>>();

  /** `root`: `toolchains/env/` in the data folder. */
  constructor(o: { root: string; fetcher: () => Pick<PackageFetcher, 'fetch'> | null }) {
    this.#root = o.root;
    this.#fetcher = o.fetcher;
  }

  /** At a run too: after a restore the folder is not there, and the very same files are fetched again. */
  install(text: string, wishes: readonly string[], o: For): Promise<Installed> {
    const digest = sha256Hex(text);
    const names = wishes.flatMap((x) => packageOf(x)?.name ?? []);
    const folder = join(this.#root, digest);
    if (existsSync(join(folder, WHOLE)))
      return Promise.resolve({ folder: realpathSync.native(folder), names });
    const there = this.#under.get(digest);
    if (there !== undefined) return there.then((x) => ({ ...x, names }));
    const work = this.#lay(text, folder, o)
      .then(() => ({ folder: realpathSync.native(folder), names }))
      .finally(() => this.#under.delete(digest));
    this.#under.set(digest, work);
    return work;
  }

  async #lay(text: string, folder: string, o: For): Promise<void> {
    const pinned = pinnedIn(text);
    const fetcher = this.#fetcher();
    if (pinned.length === 0) throw new StepFailed('packages.json is not as it was written', 'packages');
    if (fetcher === null) throw new StepFailed('no package can be fetched now', 'packages');
    mkdirSync(this.#root, { recursive: true, mode: 0o700 });
    const scratch = join(this.#root, `.under-${randomUUID()}`);
    try {
      mkdirSync(scratch, { mode: 0o700 });
      const got = join(scratch, 'got');
      const all = pinned.map((p) => ({ manager: 'npm' as const, source: NPM_SOURCE, ...p }));
      await fetcher.fetch(all, got, o);
      const tree = JSON.parse(readFileSync(join(got, 'npm', TREE), 'utf8')) as TreeEntry[];
      const made = join(scratch, 'made');
      const places = tree.flatMap((e) => e.at.map((at) => ({ at, file: join(got, 'npm', e.file) })));
      // The outer ones first: a folder is there before another is put into it.
      places.sort((a, b) => a.at.length - b.at.length);
      for (const { at, file } of places) unpack(file, join(made, at));
      writeFileSync(join(made, 'package.json'), '{}', { mode: 0o600 });
      writeFileSync(join(made, WHOLE), text, { mode: 0o600 });
      rmSync(folder, { recursive: true, force: true });
      renameSync(made, folder);
    } catch (e) {
      if (o.signal.aborted || e instanceof StepFailed) throw e;
      const why = e instanceof XinuError ? e.message : 'a file of it could not be unpacked';
      throw new StepFailed(`the packages could not be brought: ${why}`, 'packages');
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  /** Those that no version names any more, and what a crash left. */
  sweep(named: ReadonlySet<string>): void {
    if (!existsSync(this.#root) || this.#under.size > 0) return;
    for (const name of readdirSync(this.#root))
      if (!named.has(name)) rmSync(join(this.#root, name), { recursive: true, force: true });
  }
}

/** Plain files and folders alone, each below the folder of its package. */
function unpack(file: string, to: string): void {
  const root = resolve(to);
  const entries = readTarGz(readFileSync(file), UNPACKED_BYTES);
  if (entries.length > MOST_FILES) throw new StepFailed('a package holds too many files', 'packages');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  for (const { path, dir, bytes } of entries) {
    const at = resolve(root, path);
    // What lies in its `node_modules` nobody has pinned.
    if (!at.startsWith(`${root}${sep}`) || path.split('/').includes('node_modules'))
      throw new StepFailed('a package holds a file outside its folder', 'packages');
    mkdirSync(dir ? at : dirname(at), { recursive: true, mode: 0o700 });
    if (!dir) writeFileSync(at, bytes, { mode: 0o600 });
  }
}
