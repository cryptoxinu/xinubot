import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildBundles } from '../../src/build.ts';
import { placeDaemon, sha256, writeManifest } from '../../src/host-app.ts';
import { scratchDir } from '../helpers.ts';
import { APPS, lab, mac } from './lab.ts';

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
    // No answer about open programs is not the answer that none is open.
    l.bad('unanswered');
    assert.match(l.run('install-mac.sh', image).text, /not known whether .* is open/);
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
    const placed = steps.findIndex((s) => s.trimEnd().endsWith(`.new ${app}`));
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

test('host-app: the daemon gets every file that it reads beside its program', async (t) => {
  const [app, dist] = [scratchDir(t), scratchDir(t)];
  await buildBundles({ kind: 'release', outDir: dist });
  const runtime = join(scratchDir(t), 'node');
  writeFileSync(runtime, 'the runtime');
  placeDaemon(app, { runtime, dist });
  const folder = join(app, 'Contents/Resources/daemon');
  const names = readdirSync(folder);
  assert.deepEqual(names, [...readdirSync(dist).filter((n) => n !== 'xinu.mjs'), 'xinud'].sort());
  for (const name of [
    'harness.md',
    'default-bot',
    'migrations',
    'tree-sitter-bash.wasm',
    'web-tree-sitter.wasm',
  ])
    assert.ok(names.includes(name), name);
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
