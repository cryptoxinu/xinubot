import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { sha256 } from '../../src/host-app.ts';
import { layKit } from '../../src/install-kit.ts';
import { lab, mac } from './lab.ts';

/** Everything in a folder: what it is, whose mode it has, when it changed and what is in it. */
function all(folder: string): Record<string, string> {
  const names = readdirSync(folder, { recursive: true, encoding: 'utf8' }).sort();
  return Object.fromEntries(
    names.map((name) => {
      const [path, facts] = [join(folder, name), lstatSync(join(folder, name))];
      const inside = facts.isFile() ? sha256(path) : '';
      return [name, `${String(facts.mode)} ${String(facts.mtimeMs)} ${inside}`];
    }),
  );
}
const me = () => execFileSync('/usr/bin/id', ['-un'], { encoding: 'utf8' }).trim();

test(
  'install-dry-run: it changes nothing, asks for no administrator and names all that a real one changes',
  mac,
  (t) => {
    const l = lab(t);
    rmSync(l.at('Shared/Xinu Bot'), { recursive: true });
    const image = l.image('host', { placer: 'x' });
    const words = ['--folder', 'Two', '--account', me(), image];
    const before = all(l.at());
    const dry = l.run('install-mac.sh', '--dry-run', ...words);
    assert.equal(dry.status, 0, dry.text);
    assert.match(dry.text, /This was a dry run, and nothing was changed/);
    assert.match(dry.text, /version 1\.2 of Xinu Host/);
    assert.match(dry.text, /would fetch 0 MB, the reader, from huggingface\.co/);
    // The stand-in for `gh` notes that it was asked, which is no change of the installer.
    rmSync(l.at('gh.log'));
    assert.deepEqual(all(l.at()), before);

    assert.equal(l.run('install-mac.sh', ...words).status, 0);
    const said = [...dry.text.matchAll(/ (\/[^\n]*?)(?=,|$)/gm)].map((m) => m[1] ?? '');
    const made = Object.keys(all(l.at())).filter((p) => before[p] === undefined && !/^[\w-]+\.log$/.test(p));
    assert.ok(made.length > 5);
    for (const path of made.map((p) => l.at(p)))
      assert.ok(
        said.some((s) => path === s || path.startsWith(`${s}/`) || s.startsWith(`${path}/`)),
        `it did not say ${path}`,
      );

    // The next one finds the reader there and an app to replace.
    const again = l.run('install-mac.sh', '--dry-run', ...words).text;
    assert.match(again, /in the place of version 1\.2/);
    assert.doesNotMatch(again, /reader/);
  },
);

test('install-dry-run: it fails where the real one would', mac, (t) => {
  const l = lab(t);
  const image = l.image('host');
  for (const [bad, says] of [
    ['notarisation', /verify-release: notarisation: /],
    ['open', /is open, here or under another account/],
  ] as const) {
    l.bad(bad);
    const r = l.run('install-mac.sh', '--dry-run', image);
    assert.equal(r.status, 1);
    assert.match(r.text, says);
  }
  l.bad('');
  assert.match(l.run('install-mac.sh', '--dry-run', '--account', me(), image).text, /takes no --account/);
  assert.match(l.run('install-mac.sh', '--dry-run', '--remove', me()).text, /usage/);
  assert.ok(!existsSync(l.at('sudo.log')));
});

test('install-kit: it holds the scripts, and checks an image by the proof beside it', mac, (t) => {
  const l = lab(t);
  const image = l.image('host');
  const asked = (): string => readFileSync(l.at('gh.log'), 'utf8').trim().split('\n').at(-1) ?? '';
  assert.equal(l.run('install-mac.sh', image).status, 0);
  assert.doesNotMatch(asked(), /--bundle/);
  writeFileSync(`${image}.sigstore.json`, '{}');
  assert.equal(l.run('install-mac.sh', image).status, 0);
  assert.match(asked(), /^attestation verify (\S+) --bundle \1\.sigstore\.json --repo example\/xinubot /);

  const kit = l.at('Xinu Install');
  layKit(kit, { program: l.at('bin/gh'), licence: l.at('the-reader') });
  assert.deepEqual(readdirSync(kit).sort(), ['bin', 'licences', 'scripts', 'set-up-once.md']);
  const scripts = ['install-mac.sh', 'verify-release.sh', 'home-setup.sh'].map((s) => `scripts/${s}`);
  for (const program of ['bin/gh', ...scripts])
    assert.equal(lstatSync(join(kit, program)).mode & 0o777, 0o755, program);
});

test('install-kit: it starts out of a downloaded image, where macOS marks every file', mac, (t) => {
  const l = lab(t);
  const [kit, image, place] = [l.at('Xinu Install'), l.at('Xinu-Install.dmg'), l.at('kit')];
  layKit(kit, { program: l.at('bin/gh'), licence: l.at('the-reader') });
  execFileSync('/usr/bin/hdiutil', ['makehybrid', '-quiet', '-hfs', '-o', image, kit]);
  execFileSync('/usr/bin/xattr', ['-w', 'com.apple.quarantine', '0081;69000000;Safari;', image]);
  mkdirSync(place);
  // The line of the page, from where the image is opened.
  const words = ['-quiet', '-readonly', '-nobrowse', '-mountpoint', place, image];
  execFileSync('/usr/bin/hdiutil', ['attach', ...words]);
  let r;
  try {
    // It comes as far as its first question, which another of its scripts asks: this kit has no names of a builder.
    const start = [join(place, 'scripts/install-mac.sh'), '--dry-run', l.image('host')];
    r = spawnSync('/bin/bash', start, { encoding: 'utf8' });
  } finally {
    // Before the folder around it goes: what is mounted there cannot be deleted.
    spawnSync('/usr/bin/hdiutil', ['detach', '-quiet', '-force', place]);
  }
  assert.equal(r.status, 1);
  assert.match(r.stderr, /verify-release: names: .*is missing\ninstall-mac: nothing was installed/);
});
