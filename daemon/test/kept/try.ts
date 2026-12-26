import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { TestContext } from 'node:test';
import { INSTALLATION, releasesIn } from '../../../tools/src/released/folder.ts';
import { asTest } from './as-test.ts';
import { makeInstallation, tryOut } from './installation.ts';

/**
 * `pnpm try [<version>]`: the build of today on the kept installation of a release, the newest without a version, and on
 * one made now while there is no release. A script plays the model, and stand-ins play every service. It is for whoever
 * works on this code: the phone in the simulator connects to it with the line that is printed. It ends with Ctrl-C.
 */
const ROOT = join(import.meta.dirname, '../../..');
const say = (text: string): boolean => process.stdout.write(`${text}\n`);

const kept = releasesIn(ROOT);
const [version = kept[0]] = process.argv.slice(2);
if (version !== undefined && !kept.includes(version)) {
  process.stderr.write(`usage: pnpm try [<version>]\nkept: ${kept.join(', ') || 'none yet'}\n`);
  process.exit(2);
}

/** The name of the phone app, as this folder builds it. */
function phoneApp(): string {
  const config = join(ROOT, 'apps/ios/Config');
  const prefixes = ['Identity.xcconfig', 'Identity.local.xcconfig']
    .map((name) => join(config, name))
    .filter((path) => existsSync(path))
    .flatMap((path) => /^XINU_PREFIX\s*=\s*(\S+)/m.exec(readFileSync(path, 'utf8'))?.[1] ?? []);
  return `${prefixes.at(-1) ?? ''}.phone`;
}

/** At any moment Ctrl-C goes the way of the end, so that no made-up data stays on the disk. */
const stopped = new Promise<'stopped'>((resolve) => {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => resolve('stopped'));
});
const untilStopped = (does: (t: TestContext) => Promise<void>): Promise<void> =>
  asTest(async (t) => void (await Promise.race([does(t), stopped])));

let packed: Buffer | undefined;
if (version === undefined) {
  say('There is no release yet, so an installation is made now. That takes a moment.');
  await untilStopped(async (t) => void (packed = await makeInstallation(t, '0.0.1')));
} else packed = readFileSync(join(ROOT, 'releases', version, INSTALLATION));

const its = packed;
if (its !== undefined) await untilStopped((t) => runs(t, its));
// What a stand-in still waits for holds nobody up.
process.exit();

async function runs(t: TestContext, installation: Buffer): Promise<void> {
  const { code } = await tryOut(t, installation);
  const tell = async (): Promise<void> => {
    const start = `xcrun simctl launch --terminate-running-process booted ${phoneApp()}`;
    say(`\nSIMCTL_CHILD_XINU_CODE='${await code()}' ${start}\n`);
  };
  say(
    `The made-up installation ${version === undefined ? '' : `of ${version} `}runs with the code of this folder.`,
  );
  say(
    'Install the phone app in the simulator, built for debugging, and start it with this line within 5 minutes:',
  );
  await tell();
  say('In the app, "Pair with your Mac" takes the code from that line.');
  say('Return prints a new line: a code counts once. Ctrl-C ends all of it, and nothing of it stays.');
  await new Promise<void>((resolve) => {
    createInterface(process.stdin)
      .on('line', () => void tell())
      .on('close', resolve);
  });
}
