import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  INSTALLATION,
  MADE_FROM,
  type MadeFrom,
  filesOfRelease,
  releasesIn,
} from '../../../tools/src/released/folder.ts';
import { buildable } from '../../../tools/src/released/versions.ts';
import { asTest } from './as-test.ts';
import { makeInstallation, openInstallation } from './installation.ts';
import { openKilled, startsAsRelease } from './killed.ts';
import { saidWhileMade } from './more.ts';
import { type Said, whatIsSaid } from './said.ts';
import { openRestored } from './restored.ts';
import { type Fault, triesParts, triesTables } from './tries.ts';
import { leaves, returns, uses } from './way-back.ts';

/**
 * `pnpm kept make <version> <commit>`: everything that a release leaves behind in `releases/<version>/` (R-566), once.
 * `pnpm kept try [<version>]`: the build of today opens it and does there what a user does; without a version, all of them.
 * `pnpm kept prove [<version>]`: the same after a restore of its backup and after kills in the middle, and a release starts on it.
 * `pnpm kept leave <version> <folder>`, `use <folder>`, `return <folder>`: the way back. The first and the last are run from
 * the tag of that release, so their names and what they take never change.
 * `pnpm kept versions`: every published release that is kept and can be built from its tag, the newest first.
 * `pnpm kept say <version> <folder>`: what the daemon of today says on it, for the reader of an app of another release.
 */
const USAGE =
  'usage: pnpm kept make <version> <commit> | versions | try [<version>] | prove [<version>] | say <version> <folder> | ' +
  'leave <version> <folder> | use <folder> | return <folder>';
const ROOT = join(import.meta.dirname, '../../..');

const say = (text: string): boolean => process.stdout.write(`${text}\n`);
const packedOf = (version: string): Buffer => readFileSync(join(ROOT, 'releases', version, INSTALLATION));

async function make(version: string, commit: string): Promise<void> {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !/^[0-9a-f]{40}$/.test(commit)) throw new Error(USAGE);
  const folder = join(ROOT, 'releases', version);
  // It fails when the folder is there: what a release leaves behind is made once.
  mkdirSync(join(ROOT, 'releases'), { recursive: true });
  mkdirSync(folder);
  await asTest(async (t) => {
    const files = filesOfRelease(ROOT, commit, await makeInstallation(t, version));
    for (const [name, bytes] of files) writeFileSync(join(folder, name), bytes);
  });
  const { files } = JSON.parse(readFileSync(join(folder, MADE_FROM), 'utf8')) as MadeFrom;
  say(`kept: made ${Object.keys(files).length + 1} files in releases/${version}`);
}

/** Says what does not work any more, or that all of it does. */
function judge(what: string, faults: readonly Fault[]): void {
  for (const f of faults) say(`kept: ${what} (${f.letter}) ${f.part}: ${f.why}`);
  if (faults.length === 0) say(`kept: ${what} works as it did`);
  else process.exitCode = 1;
}
const isAny = (versions: readonly string[]): boolean =>
  versions.length > 0 || !say('kept: there is no release yet');

async function tryAll(versions: readonly string[]): Promise<void> {
  if (!isAny(versions)) return;
  for (const version of versions)
    await asTest(async (t) => {
      const opened = await openInstallation(t, packedOf(version));
      judge(version, [...(await triesParts(opened, { version })), ...(await triesTables(t, opened))]);
    });
}

async function proveAll(versions: readonly string[]): Promise<void> {
  if (!isAny(versions)) return;
  for (const version of versions) {
    const packed = packedOf(version);
    await asTest(async (t) =>
      judge(
        `${version}, restored,`,
        await triesParts(await openRestored(t, packed), { version, way: 'set' }),
      ),
    );
    await asTest(async (t) => {
      const opened = await openKilled(t, packed);
      judge(`${version}, killed,`, [
        ...(await triesParts(opened, { version })),
        ...(await triesTables(t, opened)),
      ]);
    });
    await asTest(async (t) => {
      const broken = await startsAsRelease(t, packed);
      judge(
        `${version}, as a release,`,
        broken.map((part) => ({ part, letter: 'a', why: 'it does not start' })),
      );
    });
  }
}

/** The way back, one act of it. */
const goes = {
  leave: (version: string, folder: string) =>
    asTest((t) => leaves(t, { packed: packedOf(version), version, folder: resolve(folder) })),
  use: (folder: string) => asTest(async (t) => judge('the new build', await uses(t, resolve(folder)))),
  return: (folder: string) =>
    asTest(async (t) => {
      const { differs, ...opened } = await returns(t, resolve(folder));
      const other = differs.map((part): Fault => ({ part, letter: 'a', why: 'it is not as it was' }));
      judge('the older build', [...other, ...(await triesParts(opened, { way: 'back' }))]);
    }),
};

async function speak(version: string, folder: string): Promise<void> {
  mkdirSync(folder, { recursive: true });
  await asTest(async (t) => {
    // What is read is asked of the old installation, and what is done is done on one of today.
    const said: Said[] = [];
    await makeInstallation(t, '0.0.1', async (made) => void said.push(...(await saidWhileMade(made))));
    const { w } = await openInstallation(t, packedOf(version));
    said.push(...(await whatIsSaid(w)));
    said.forEach((s, i) => writeFileSync(join(folder, `${i}.json`), JSON.stringify(s)));
    say(`kept: ${said.length} answers and events in ${folder}`);
  });
}

/** Ask only for the programs. The upgrade and restore trials above still use every kept installation. */
function versions(): void {
  const published = execFileSync(
    'gh',
    [
      'api',
      '--paginate',
      'repos/{owner}/{repo}/releases?per_page=100',
      '--jq',
      '.[] | select(.draft == false) | .tag_name',
    ],
    { cwd: ROOT, encoding: 'utf8' },
  );
  const its = buildable(ROOT, new Set(published.split('\n')));
  const others = releasesIn(ROOT).filter((v) => !its.includes(v));
  for (const v of others)
    process.stderr.write(
      `::warning::${v} has no tag or was never published. Its program is not tried here\n`,
    );
  say(its.join('\n'));
}

const [act, version, more] = process.argv.slice(2);
if (act === 'make' && version !== undefined && more !== undefined) await make(version, more);
else if (act === 'versions') versions();
else if (act === 'try') await tryAll(version === undefined ? releasesIn(ROOT) : [version]);
else if (act === 'prove') await proveAll(version === undefined ? releasesIn(ROOT) : [version]);
else if (act === 'leave' && version !== undefined && more !== undefined) await goes.leave(version, more);
else if ((act === 'use' || act === 'return') && version !== undefined) await goes[act](version);
else if (act === 'say' && version !== undefined && more !== undefined) await speak(version, resolve(more));
else throw new Error(USAGE);
