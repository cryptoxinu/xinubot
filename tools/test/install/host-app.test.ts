import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { MAC_HANDS } from '../../../daemon/src/desk/hands-open.ts';
import { buildBundles } from '../../src/build.ts';
import { pinnedTools } from '../../src/fetch-tools.ts';
import {
  hostEntry,
  nameApp,
  namedKeys,
  placeDaemon,
  readIdentity,
  signApp,
  writeManifest,
} from '../../src/host-app.ts';
import {
  EMBEDDER_LIBRARIES,
  EMBEDDER_MODEL,
  LICENCE_FILES,
  type Parts,
  SIGNED_FILES,
  contentsProblems,
  daemonFolder,
  filesIn,
  hostFiles,
  schemaIn,
  sha256,
} from '../../src/host-contents.ts';
import { ROOT } from '../../src/lib.ts';
import { scratchDir } from '../helpers.ts';
import { mac } from './lab.ts';

const write = (file: string, text: string): string => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
};

const OTHER = { team: 'TEAM', prefix: 'org.example', repository: 'example/bot' };

/** An app as Xcode leaves it, and small files in the place of everything that goes into it. */
function lab(t: TestContext, o: { program?: string } = {}) {
  const root = scratchDir(t);
  const program = (file: string): string => {
    if (o.program === undefined) return write(file, file.slice(root.length));
    mkdirSync(dirname(file), { recursive: true });
    cpSync(o.program, file);
    chmodSync(file, 0o755);
    return file;
  };
  const app = join(root, 'Xinu Host.app');
  const info = {
    ...{ CFBundleExecutable: 'Xinu Host', CFBundlePackageType: 'APPL' },
    ...namedKeys({ team: '', prefix: 'dev.example.xinubot', repository: '' }),
  };
  write(join(app, 'Contents/Info.plist'), JSON.stringify(info));
  write(join(app, 'Contents/PkgInfo'), 'APPL????');
  write(join(app, 'Contents/Resources/AppIcon.icns'), 'icns');
  write(join(app, 'Contents/Resources/Assets.car'), 'BOMStore');
  write(join(app, 'Contents/Resources/loss-export-retirement.md'), '# The page');
  for (const name of ['Install.command', 'install.sh', 'xinu.guest.plist', 'xinu.guest.desk.plist'])
    write(
      join(app, 'Contents/Resources/GuestKit', name),
      readFileSync(join(ROOT, 'apps/mac/GuestKit', name), 'utf8'),
    );
  for (const name of [
    ...['GRDB_GRDB.bundle/Contents/Info.plist', 'GRDB_GRDB.bundle/Contents/Resources/PrivacyInfo.xcprivacy'],
    'XinuPlatform_XinuCompat.bundle/Contents/Info.plist',
    ...['frame.html', 'frame.js'].map(
      (file) => `XinuPlatform_XinuCompat.bundle/Contents/Resources/Free/${file}`,
    ),
  ])
    write(join(app, 'Contents/Resources', name), '');
  write(join(app, 'Contents/Library/LaunchAgents/agent.plist'), '');
  for (const name of [
    ...['Xinu Host', 'xinu-docs', 'xinu-guest', 'xinu-link', 'xinu-media', 'xinu-place', 'xinu-stop'],
    ...['xinu-vm', 'xinu-install', 'xinu-warden'],
  ])
    program(join(app, 'Contents/MacOS', name));

  const dist = join(root, 'dist');
  for (const name of ['xinud.mjs', 'xinu.mjs', 'migrations/1.sql', 'licences/packages.txt'])
    write(join(dist, name), name);
  const llama = join(root, 'llama');
  // In the archive the names that the program asks for are links.
  for (const name of EMBEDDER_LIBRARIES) {
    program(join(llama, `real-${name}`));
    symlinkSync(`real-${name}`, join(llama, name));
  }
  const from: Parts = {
    ...{ dist, runtime: program(join(root, 'node')), server: program(join(llama, 'llama-server')) },
    model: write(join(root, 'cache/bekko.archive'), 'the model'),
    licences: { 'node.txt': write(join(root, 'LICENSE'), 'of the runtime') },
  };
  placeDaemon(app, from);
  writeManifest(app);
  return { app, from, folder: daemonFolder(app) };
}

test('host-app: the daemon gets every file that a release reads beside its program', async (t) => {
  const { app, from, folder } = lab(t);
  write(join(folder, 'of-an-older-build'), '');
  await buildBundles({ kind: 'release', outDir: from.dist });
  placeDaemon(app, from);
  const names = readdirSync(folder);
  const built = readdirSync(from.dist).filter((n) => n !== 'xinu.mjs');
  assert.deepEqual(names, [...built, 'xinud', 'embedder'].sort());
  for (const name of [
    ...['harness.md', 'default-bot', 'migrations', 'licences'],
    ...['tree-sitter-bash.wasm', 'web-tree-sitter.wasm'],
  ])
    assert.ok(names.includes(name), name);
});

test('host-app: the embedder lies whole beside the daemon, under the names that both ask for', (t) => {
  const { folder } = lab(t);
  assert.deepEqual(
    readdirSync(join(folder, 'embedder')),
    ['llama-server', EMBEDDER_MODEL, ...EMBEDDER_LIBRARIES].sort(),
  );
  // Xinu Host starts nothing from a folder that holds a link.
  for (const file of filesIn(folder)) assert.ok(lstatSync(join(folder, file)).isFile(), file);

  const asked = readFileSync(join(ROOT, 'daemon/src/memory/embed/pinned.ts'), 'utf8');
  const pinned = pinnedTools().find((p) => p.name === 'bekko-embedding');
  assert.ok(pinned !== undefined && pinned.url.endsWith(`/${EMBEDDER_MODEL}`));
  assert.ok(asked.includes(EMBEDDER_MODEL) && asked.includes(pinned.sha256));
});

test('host-app: every file of the signed app is known without the app, and its schema is its newest migration', (t) => {
  const { app, from, folder } = lab(t);
  for (const name of SIGNED_FILES) write(join(app, name), 'of the signature');
  // The lab has the licence of the runtime alone.
  for (const name of LICENCE_FILES) write(join(folder, 'licences', name), 'a licence');
  assert.deepEqual(hostFiles(filesIn(from.dist)), filesIn(app));

  assert.throws(() => schemaIn(app), /holds no migration/);
  for (const name of ['0002_two.sql', '0011_eleven.sql', '0009_nine.sql', '0040_notes.txt'])
    write(join(folder, 'migrations', name), '');
  assert.equal(schemaIn(app), 11);
});

test('host-app: the manifest names every file of the daemon with its digest', (t) => {
  const { app, folder } = lab(t);
  writeManifest(app); // it never lists itself
  const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')) as {
    files: Record<string, string>;
  };
  assert.deepEqual(
    Object.keys(manifest.files),
    filesIn(folder).filter((f) => f !== 'manifest.json'),
  );
  assert.equal(manifest.files['xinud'], sha256(join(folder, 'xinud')));
});

test('host-app: the check names each file that is too few, too many, another one or a link', (t) => {
  const { app, from, folder } = lab(t);
  assert.deepEqual(contentsProblems(app, from), []);
  rmSync(join(folder, 'embedder', EMBEDDER_MODEL));
  rmSync(join(app, 'Contents/MacOS/xinu-link'));
  write(join(folder, 'embedder/more'), '');
  write(join(app, 'Contents/Frameworks/other.dylib'), '');
  writeFileSync(join(folder, 'xinud.mjs'), 'another');
  rmSync(join(folder, 'migrations/1.sql'));
  symlinkSync('/etc/hosts', join(folder, 'migrations/1.sql'));
  writeManifest(app);
  assert.deepEqual(
    contentsProblems(app, from).sort(),
    [
      'changed: xinud.mjs',
      `missing: embedder/${EMBEDDER_MODEL}`,
      'missing: Contents/MacOS/xinu-link',
      'no plain file: migrations/1.sql',
      'against the list of the daemon: no plain file: migrations/1.sql',
      'not known: Contents/Frameworks/other.dylib',
      'not known: embedder/more',
    ].sort(),
  );
  // Changed after the list was written.
  writeFileSync(join(folder, 'xinud'), 'another');
  assert.ok(contentsProblems(app, from).includes('against the list of the daemon: changed: xinud'));
});

test('host-app: nothing is signed when the daemon is not the one that was built', (t) => {
  const { app, folder } = lab(t);
  writeFileSync(join(folder, 'xinud.mjs'), 'another');
  const who = { ...OTHER, certificate: '-', timestamp: false };
  assert.throws(() => signApp(app, who), /not the one that was built: changed: xinud\.mjs/);
});

test('host-app: every name of the builder has its value when the app is signed', () => {
  assert.deepEqual(namedKeys(OTHER), {
    ...{ CFBundleIdentifier: 'org.example.host', XinuAgentLabel: 'org.example.host.agent' },
    ...{ XinuClientId: 'org.example.client', XinuDaemonId: 'org.example.daemon' },
    ...{ XinuGroup: 'TEAM.org.example', XinuOfferService: 'TEAM.org.example.offer', XinuTeam: 'TEAM' },
    // Without these two Xinu Host finds neither its next release nor the program that puts it in place.
    ...{ XinuPlaceId: 'org.example.place', XinuRepository: 'example/bot' },
  });
  // What Xcode writes into a build with names of its own is the same.
  const config = readFileSync(join(ROOT, 'apps/mac/Config/Identity.xcconfig'), 'utf8');
  for (const line of [
    'XINU_AGENT_LABEL = $(XINU_PREFIX).host.agent',
    'XINU_OFFER_SERVICE = $(XINU_GROUP).offer',
    'XINU_PLACE_ID = $(XINU_PREFIX).place',
  ])
    assert.ok(config.includes(line), line);
});

test('host-app: the names are read from the file of the builder', (t) => {
  const file = join(scratchDir(t), 'Identity.local.xcconfig');
  writeFileSync(file, 'XINU_TEAM = TEAM\nXINU_PREFIX = org.example\nXINU_REPOSITORY = example/bot\n');
  assert.deepEqual(readIdentity(file), OTHER);
  // Somebody who publishes nothing leaves the last one out.
  writeFileSync(file, 'XINU_TEAM = TEAM\nXINU_PREFIX = org.example\n');
  assert.deepEqual(readIdentity(file), { ...OTHER, repository: '' });
  writeFileSync(file, 'XINU_TEAM = TEAM\n');
  assert.throws(() => readIdentity(file), /are missing/);
});

test('host-app: only the list of the app itself asks for a name of the builder', () => {
  // Signing fills that list and nothing else: a name that is compiled into a program stays a placeholder.
  const folder = join(ROOT, 'apps/mac/Config');
  const asking = readdirSync(folder)
    .filter((name) => name.endsWith('.plist'))
    .filter((name) => readFileSync(join(folder, name), 'utf8').includes('$(XINU_'));
  assert.deepEqual(asking, ['Info.plist']);
});

test('host-app: signing puts the names into the app and its job', mac, (t) => {
  const { app } = lab(t);
  nameApp(app, OTHER);
  const read = (file: string): Record<string, unknown> =>
    JSON.parse(
      execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(app, 'Contents', file)], {
        encoding: 'utf8',
      }),
    ) as Record<string, unknown>;
  assert.equal(read('Info.plist')['XinuGroup'], 'TEAM.org.example');
  assert.equal(read('Info.plist')['XinuRepository'], 'example/bot');
  const job = read('Library/LaunchAgents/agent.plist');
  assert.equal(job['Label'], 'org.example.host.agent');
  assert.deepEqual(job['MachServices'], { 'TEAM.org.example.offer': true });
});

test('host-app: every program is signed, and only a try-out may load libraries of nobody', mac, (t) => {
  const { app, folder } = lab(t, { program: '/usr/bin/true' });
  const rights = (file: string): string =>
    execFileSync('/usr/bin/codesign', ['-d', '--entitlements', '-', '--xml', file], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  const signed = (file: string): string =>
    execFileSync('/bin/sh', ['-c', '/usr/bin/codesign -dv "$1" 2>&1', 'sh', file], { encoding: 'utf8' });
  const o = { ...OTHER, certificate: '-', timestamp: false };
  const server = join(folder, 'embedder/llama-server');
  signApp(app, { ...o, trial: true });
  assert.match(rights(server), /disable-library-validation/);
  assert.doesNotMatch(rights(join(folder, 'xinud')), /disable-library-validation/);
  signApp(app, o);
  assert.doesNotMatch(rights(server), /disable-library-validation/);
  // The program of root knows by this name alone whose builds it may put in place.
  assert.match(signed(join(app, 'Contents/MacOS/xinu-place')), /^Identifier=org\.example\.place$/m);
  for (const name of ['llama-server', ...EMBEDDER_LIBRARIES]) {
    const said = signed(join(folder, 'embedder', name));
    assert.match(said, /Identifier=org\.example\.embedder/, name);
    assert.match(said, /flags=0x\w+\(adhoc,runtime\)/, name);
  }
});

test('host-app: release.json says which schema the app brings', mac, (t) => {
  const { app, folder } = lab(t);
  write(join(folder, 'migrations/0042_last.sql'), '');
  const info = { CFBundleIdentifier: 'org.example.host', CFBundleShortVersionString: '1.2.0' };
  const more = { CFBundleVersion: '7', LSMinimumSystemVersion: '26.0' };
  write(join(app, 'Contents/Info.plist'), JSON.stringify({ ...info, ...more }));
  const image = write(join(scratchDir(t), 'one.dmg'), 'an image');
  const entry = hostEntry(app, image, 'c0'.repeat(20));
  assert.deepEqual([entry['schemaVersion'], entry['version'], entry['build']], [42, '1.2.0', 7]);
});

test('host-app: a kit with the hands off never installs the desktop agent or asks for Accessibility', (t) => {
  MAC_HANDS.open = false;
  t.after(() => (MAC_HANDS.open = true));
  const { app } = lab(t);
  const shell = readFileSync(join(app, 'Contents/Resources/GuestKit/install.sh'), 'utf8');
  assert.match(shell, /^hands=off$/m);
  const guard = shell.indexOf('if [ "$hands" = on ]');
  assert.ok(guard > 0);
  for (const line of [
    'install -o root -g wheel -m 644 "$here/xinu.guest.desk.plist"',
    'launchctl bootstrap "gui/',
    'Privacy_Accessibility',
    'notifyutil -g',
  ]) {
    assert.ok(shell.indexOf(line) > guard && shell.indexOf(line) < shell.indexOf('\nfi', guard), line);
  }
});

test('host-app: a kit follows the switch of the hands, and only that one line changes', (t) => {
  const { app } = lab(t);
  const ours = readFileSync(join(ROOT, 'apps/mac/GuestKit/install.sh'), 'utf8');
  const shell = readFileSync(join(app, 'Contents/Resources/GuestKit/install.sh'), 'utf8');
  assert.equal(shell, ours.replace(/^hands=off$/m, MAC_HANDS.open ? 'hands=on' : 'hands=off'));
});

test('E4: the virtual guest check precedes any use of the desktop', () => {
  const main = readFileSync(join(ROOT, 'spikes/E4/Sources/e4/main.swift'), 'utf8');
  const guard = main.indexOf('guard ThisGuest.isVirtual');
  assert.ok(guard >= 0 && guard < main.indexOf('AXIsProcessTrusted()'));
});

test('host-app: an upgrade removes a previous agent when off and starts one when on', (t) => {
  const { app } = lab(t);
  const shell = readFileSync(join(app, 'Contents/Resources/GuestKit/install.sh'), 'utf8');
  const start = shell.indexOf('launchctl bootout "gui/');
  const end = shell.indexOf('# The host shuts');
  assert.ok(start > 0 && end > start);
  const run = (hands: string): string =>
    execFileSync('/bin/sh', ['-s', hands], {
      encoding: 'utf8',
      input: `
set -eu
hands=$1
desk=old
account=501
here=.
launchctl() { echo "$1"; }
install() { echo installed; }
open() { echo accessibility; }
notifyutil() { echo 'test 1'; }
rm() { echo removed; }
${shell.slice(start, end)}
`,
    });
  assert.match(run('off'), /^bootout\nremoved\n$/);
  assert.match(run('on'), /bootout\ninstalled\nbootstrap[\s\S]*accessibility/);
});
