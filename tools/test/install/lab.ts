import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { type TestContext } from 'node:test';
import { sha256 } from '../../src/host-app.ts';
import { ROOT } from '../../src/lib.ts';
import { scratchDir } from '../helpers.ts';

export const mac = { skip: process.platform !== 'darwin' && 'needs macOS' };
export const APPS = {
  host: { name: 'Xinu Host', id: 'dev.example.xinubot.host' },
  clientMac: { name: 'Xinu Bot', id: 'dev.example.xinubot.client' },
};
type Kind = keyof typeof APPS;
const COMMIT = 'a'.repeat(40);

/**
 * A folder on the disk of macOS, wherever TMPDIR lies. Only the folder that an image is opened in needs it: macOS gives
 * an account no mount point on a volume that ignores ownership, and outside disks do so by default.
 */
function folderWithOwners(t: TestContext): string {
  const own = execFileSync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8' }).trim();
  const folder = mkdtempSync(join(own, 'xinu-tools-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/**
 * The real scripts in a folder of the test. No machine of a test has a Developer ID, so `codesign` and the look-up of
 * the provenance are stand-ins that answer what a file beside them says, and the apps go to a folder of the test.
 */
export function lab(t: TestContext) {
  const root = scratchDir(t);
  const works = folderWithOwners(t);
  const at = (...p: string[]) => join(root, ...p);
  for (const d of [
    'scripts',
    'apps/mac/Config',
    'Applications',
    'bin',
    'Library/LaunchDaemons',
    'Library/Application Support',
  ])
    mkdirSync(at(d), { recursive: true });
  writeFileSync(
    at('apps/mac/Config/Identity.local.xcconfig'),
    'XINU_TEAM = TEAM\nXINU_PREFIX = dev.example.xinubot\nXINU_REPOSITORY = example/xinubot\n',
  );
  const program = (name: string, text: string) => {
    writeFileSync(at('bin', name), `#!/bin/bash\n${text}\n`);
    chmodSync(at('bin', name), 0o755);
  };
  program(
    'codesign',
    `bad=$(cat '${at('bad')}' 2>/dev/null)
case "$*" in
  *notarized*) [ "$bad" != notarisation ] ;;
  *subject.OU*) [ "$bad" != team ] ;;
  *) [ "$bad" != signature ] ;;
esac`,
  );
  program('gh', `[ "$(cat '${at('bad')}' 2>/dev/null)" != provenance ] && [[ "$*" == *${COMMIT}* ]]`);
  // What is open on the Mac of a test is not its business.
  program(
    'pgrep',
    `case "$(cat '${at('bad')}' 2>/dev/null)" in
  open) exit 0 ;;
  unanswered) exit 3 ;;
  reopened) [ -e '${at('sudo.log')}' ]; exit ;;
esac
exit 1`,
  );
  // Nothing of a test becomes a job of this Mac.
  program(
    'launchctl',
    `echo "$*" >> '${at('launchctl.log')}'
bad=$(cat '${at('bad')}' 2>/dev/null)
[ "$1" != bootstrap ] || [ "$bad" != launchd ]`,
  );
  // An account of a test may be no administrator, and gives nothing to root. The install can also end, without a chance
  // to tidy up, right before one of its steps.
  program(
    'sudo',
    `bad=$(cat '${at('bad')}' 2>/dev/null)
[ "$bad" != administrator ] || exit 1
# One line for each step, also for one that carries a small program.
tr '\\n' ' ' <<< "$*" >> '${at('sudo.log')}'; echo >> '${at('sudo.log')}'
if [ "$bad" = "cut $(grep -c '' '${at('sudo.log')}')" ]; then
  kill -9 $PPID
  exit 1
fi
case "$1" in -v | */chown) exit 0 ;; */osascript) [ "$bad" != volume ] || exit 1 ;; esac
exec "$@"`,
  );
  for (const name of ['verify-release.sh', 'install-mac.sh']) {
    const text = readFileSync(join(ROOT, 'scripts', name), 'utf8')
      .replace(/^CODESIGN=.*$/m, `CODESIGN='${at('bin/codesign')}'`)
      .replace(/^GH=.*$/m, `GH='${at('bin/gh')}'`)
      .replace(/^PGREP=.*$/m, `PGREP='${at('bin/pgrep')}'`)
      .replace(/^LAUNCHCTL=.*$/m, `LAUNCHCTL='${at('bin/launchctl')}'`)
      .replace(/^LIBRARY=.*$/m, `LIBRARY='${at('Library')}'`)
      // It waits for launchd, and nothing here needs time.
      .replace(/^ *sleep .*$/m, '')
      .replace(/^SUDO=.*$/m, `SUDO='${at('bin/sudo')}'`)
      // Nothing here belongs to root, so the account of the test stands for it.
      .replace(/^ROOT=.*$/m, `ROOT=${String(process.getuid?.())}`)
      .replace(/^work=.*$/m, `work=$(mktemp -d '${join(works, 'work')}.XXXXXX')`)
      .replace(/^APPLICATIONS=.*$/m, `APPLICATIONS='${at('Applications')}'`);
    writeFileSync(at('scripts', name), text);
    chmodSync(at('scripts', name), 0o755);
  }
  return {
    at,
    bad: (check: string) => writeFileSync(at('bad'), check),
    image(kind: Kind, o: { id?: string; version?: string; placer?: string } = {}): string {
      const folder = at(`image-${kind}`);
      const contents = join(folder, `${APPS[kind].name}.app`, 'Contents');
      mkdirSync(contents, { recursive: true });
      const info = {
        CFBundleIdentifier: o.id ?? APPS[kind].id,
        CFBundleShortVersionString: '1.2',
        CFBundleVersion: '7',
        XinuPlaceId: 'dev.example.xinubot.place',
      };
      writeFileSync(join(contents, 'Info.plist'), JSON.stringify(info));
      if (o.placer !== undefined) {
        mkdirSync(join(contents, 'MacOS'), { recursive: true });
        writeFileSync(join(contents, 'MacOS/xinu-place'), o.placer, { mode: 0o755 });
      }
      const file = at(`${kind}.dmg`);
      rmSync(file, { force: true });
      execFileSync('/usr/bin/hdiutil', ['makehybrid', '-quiet', '-hfs', '-o', file, folder]);
      const { size } = statSync(file);
      const entry = {
        bundleId: APPS[kind].id,
        version: o.version ?? '1.2',
        build: 7,
        commit: COMMIT,
        sha256: sha256(file),
        size,
        minMacos: '27.0',
      };
      writeFileSync(at('release.json'), JSON.stringify({ [kind]: entry }));
      return file;
    },
    run(script: string, ...args: string[]) {
      const r = spawnSync(at('scripts', script), args, { encoding: 'utf8' });
      // What was cut off could not tidy up.
      for (const d of readdirSync(works)) {
        spawnSync('/usr/bin/hdiutil', ['detach', '-quiet', '-force', join(works, d, 'mount')]);
        rmSync(join(works, d), { recursive: true });
      }
      return { status: r.status, text: r.stdout + r.stderr };
    },
  };
}
