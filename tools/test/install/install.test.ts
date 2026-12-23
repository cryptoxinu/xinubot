import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { sha256, writeManifest } from '../../src/host-app.ts';
import { ROOT } from '../../src/lib.ts';
import { scratchDir } from '../helpers.ts';

const mac = { skip: process.platform !== 'darwin' && 'needs macOS' };
const APPS = {
  host: { name: 'Xinu Host', id: 'dev.example.xinubot.host' },
  clientMac: { name: 'Xinu Bot', id: 'dev.example.xinubot.client' },
};
type Kind = keyof typeof APPS;
const COMMIT = 'a'.repeat(40);

/**
 * The real scripts in a folder of the test. No machine of a test has a Developer ID, so `codesign` and the look-up of
 * the provenance are stand-ins that answer what a file beside them says, and the apps go to a folder of the test.
 */
function lab(t: TestContext) {
  const root = scratchDir(t);
  const at = (...p: string[]) => join(root, ...p);
  for (const d of ['scripts', 'apps/mac/Config', 'Applications', 'bin'])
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
  program('pgrep', `[ "$(cat '${at('bad')}' 2>/dev/null)" = open ]`);
  // An account of a test may be no administrator, and gives nothing to root.
  program(
    'sudo',
    `[ "$(cat '${at('bad')}' 2>/dev/null)" != administrator ] || exit 1
echo "$*" >> '${at('sudo.log')}'
case "$1" in -v | */chown) exit 0 ;; esac
exec "$@"`,
  );
  for (const name of ['verify-release.sh', 'install-mac.sh']) {
    const text = readFileSync(join(ROOT, 'scripts', name), 'utf8')
      .replace(/^CODESIGN=.*$/m, `CODESIGN='${at('bin/codesign')}'`)
      .replace(/^GH=.*$/m, `GH='${at('bin/gh')}'`)
      .replace(/^PGREP=.*$/m, `PGREP='${at('bin/pgrep')}'`)
      .replace(/^SUDO=.*$/m, `SUDO='${at('bin/sudo')}'`)
      .replace(/^APPLICATIONS=.*$/m, `APPLICATIONS='${at('Applications')}'`);
    writeFileSync(at('scripts', name), text);
    chmodSync(at('scripts', name), 0o755);
  }
  return {
    at,
    bad: (check: string) => writeFileSync(at('bad'), check),
    image(kind: Kind, o: { id?: string; version?: string } = {}): string {
      const folder = at(`image-${kind}`);
      const contents = join(folder, `${APPS[kind].name}.app`, 'Contents');
      mkdirSync(contents, { recursive: true });
      const info = {
        CFBundleIdentifier: o.id ?? APPS[kind].id,
        CFBundleShortVersionString: '1.2',
        CFBundleVersion: '7',
      };
      writeFileSync(join(contents, 'Info.plist'), JSON.stringify(info));
      const file = at(`${kind}.dmg`);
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
      return { status: r.status, text: r.stdout + r.stderr };
    },
  };
}

for (const kind of ['host', 'clientMac'] as const) {
  test(`install-check: ${APPS[kind].name} is installed only when every check passed`, mac, (t) => {
    const l = lab(t);
    const image = l.image(kind);
    const app = l.at('Applications', `${APPS[kind].name}.app`);
    mkdirSync(app);
    writeFileSync(join(app, 'old'), '');
    for (const check of ['signature', 'team', 'notarisation', 'provenance']) {
      l.bad(check);
      const r = l.run('install-mac.sh', image);
      assert.equal(r.status, 1);
      assert.match(r.text, new RegExp(`verify-release: ${check}: `));
      assert.deepEqual(readdirSync(app), ['old'], 'nothing was replaced');
    }
    l.bad('open');
    assert.match(l.run('install-mac.sh', image).text, /is open, here or under another account/);
    l.bad('administrator');
    assert.match(l.run('install-mac.sh', image).text, /not an administrator/);
    assert.deepEqual(readdirSync(app), ['old']);
    l.bad('');
    const altered = l.at('altered.dmg');
    cpSync(image, altered);
    writeFileSync(altered, 'x', { flag: 'a' });
    assert.match(l.run('install-mac.sh', altered).text, /verify-release: digest: /);
    assert.deepEqual(readdirSync(app), ['old']);

    const good = l.run('install-mac.sh', image);
    assert.equal(good.status, 0, good.text);
    assert.deepEqual(readdirSync(app), ['Contents']);
    assert.deepEqual(readdirSync(l.at('Applications')), [`${APPS[kind].name}.app`]);
    // It belongs to root before it stands at its place.
    const steps = readFileSync(l.at('sudo.log'), 'utf8').split('\n');
    const owned = steps.findIndex((s) => s.startsWith('/usr/sbin/chown -R root:wheel '));
    const placed = steps.findIndex((s) => s.endsWith(`.new ${app}`));
    assert.ok(owned >= 0 && placed > owned, steps.join('\n'));
    assert.equal(statSync(app).mode & 0o022, 0);
  });
}

test('install-check: another bundle id, version or kind of file is refused', mac, (t) => {
  const l = lab(t);
  const other = l.image('host', { id: 'dev.example.other' });
  assert.match(l.run('verify-release.sh', other).text, /verify-release: bundle-id: /);
  const release = readFileSync(l.at('release.json'), 'utf8');
  writeFileSync(l.at('release.json'), release.replace(APPS.host.id, 'dev.example.other'));
  assert.match(l.run('verify-release.sh', other).text, /verify-release: bundle-id: /);
  const old = l.image('clientMac', { version: '1.1' });
  assert.match(l.run('verify-release.sh', old).text, /verify-release: version: /);
  assert.match(l.run('verify-release.sh', l.at('image-host/Xinu Host.app')).text, /verify-release: image: /);
});

test('install-check: a link at the place of the app is not followed', mac, (t) => {
  const l = lab(t);
  const image = l.image('host');
  mkdirSync(l.at('elsewhere'));
  symlinkSync(l.at('elsewhere'), l.at('Applications/Xinu Host.app'));
  assert.equal(l.run('install-mac.sh', image).status, 1);
  assert.deepEqual(readdirSync(l.at('elsewhere')), []);
});

test('host-app: the manifest names every file of the daemon with its digest', (t) => {
  const app = scratchDir(t);
  const folder = join(app, 'Contents/Resources/daemon');
  mkdirSync(join(folder, 'migrations'), { recursive: true });
  for (const file of ['xinud', 'xinud.mjs', 'migrations/1.sql']) writeFileSync(join(folder, file), file);
  writeManifest(app);
  writeManifest(app); // it never lists itself
  const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')) as {
    files: Record<string, string>;
  };
  assert.deepEqual(Object.keys(manifest.files), ['migrations/1.sql', 'xinud', 'xinud.mjs']);
  assert.equal(manifest.files['xinud'], sha256(join(folder, 'xinud')));
});
