import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { TestContext } from 'node:test';
import {
  INSTALLATION,
  MADE_FROM,
  type MadeFrom,
  filesOfRelease,
  releasesIn,
} from '../../../tools/src/released/folder.ts';
import { makeInstallation, openInstallation } from './installation.ts';
import { saidWhileMade } from './more.ts';
import { type Said, whatIsSaid } from './said.ts';
import { triesParts, triesTables } from './tries.ts';

/**
 * `pnpm kept make <version> <commit>`: everything that a release leaves behind in `releases/<version>/` (R-566), once.
 * `pnpm kept try [<version>]`: the build of today opens it and does there what a user does; without a version, all of them.
 * `pnpm kept say <version> <folder>`: what the daemon of today says on it, for the reader of an app of another release.
 */
const USAGE = 'usage: pnpm kept make <version> <commit> | try [<version>] | say <version> <folder>';
const ROOT = join(import.meta.dirname, '../../..');

/** The world of the parts is one of the tests, and all it asks of a test is to be told of its end. */
async function asTest(does: (t: TestContext) => Promise<void>): Promise<void> {
  const ends: (() => unknown)[] = [];
  const t = { after: (fn: () => unknown) => void ends.push(fn) } as unknown as TestContext;
  try {
    await does(t);
  } finally {
    for (const end of ends) await end();
  }
}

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

async function tryAll(versions: readonly string[]): Promise<void> {
  if (versions.length === 0) say('kept: there is no release yet');
  for (const version of versions)
    await asTest(async (t) => {
      const opened = await openInstallation(t, packedOf(version));
      const faults = [...(await triesParts(opened, { version })), ...(await triesTables(t, opened))];
      for (const f of faults) say(`kept: ${version} (${f.letter}) ${f.part}: ${f.why}`);
      if (faults.length === 0) say(`kept: ${version} works as it did`);
      else process.exitCode = 1;
    });
}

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

const [act, version, more] = process.argv.slice(2);
if (act === 'make' && version !== undefined && more !== undefined) await make(version, more);
else if (act === 'try') await tryAll(version === undefined ? releasesIn(ROOT) : [version]);
else if (act === 'say' && version !== undefined && more !== undefined) await speak(version, resolve(more));
else throw new Error(USAGE);
