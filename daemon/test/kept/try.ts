import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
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

let packed!: Buffer;
if (version === undefined) {
  say('There is no release yet, so an installation is made now. That takes a moment.');
  await asTest(async (t) => void (packed = await makeInstallation(t, '0.0.1')));
} else packed = readFileSync(join(ROOT, 'releases', version, INSTALLATION));

await asTest(async (t) => {
  const { code } = await tryOut(t, packed);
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
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
    createInterface(process.stdin)
      .on('line', () => void tell())
      .on('close', resolve);
  });
});
// What a stand-in still waits for holds nobody up.
process.exit();
