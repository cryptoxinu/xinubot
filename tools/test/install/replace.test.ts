import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { lab, mac } from './lab.ts';

/** What stands at the place of the app: the version that was there, the one of the image, or nothing. */
function standing(app: string): string {
  if (!existsSync(app)) return 'nothing';
  return existsSync(join(app, 'old')) ? 'old' : existsSync(join(app, 'Contents/Info.plist')) ? 'new' : 'part';
}

test('install-check: an app that was opened during the question for the password stays', mac, (t) => {
  const l = lab(t);
  const image = l.image('host');
  const app = l.at('Applications/Xinu Host.app');
  mkdirSync(join(app, 'old'), { recursive: true });
  for (const [bad, says] of [
    ['reopened', /is open, here or under another account/],
    ['volume', /could not be put in place. The app that was there still is/],
  ] as const) {
    l.bad(bad);
    const r = l.run('install-mac.sh', image);
    assert.equal(r.status, 1);
    assert.match(r.text, says);
    assert.equal(standing(app), 'old');
    assert.deepEqual(readdirSync(l.at('Applications')), ['Xinu Host.app'], 'nothing is left beside it');
    rmSync(l.at('sudo.log'));
  }
});

test('install-check: an install that is cut off at any step leaves an app that works', mac, (t) => {
  const l = lab(t);
  const image = l.image('host');
  const app = l.at('Applications/Xinu Host.app');
  // The checks have their own tests; here only the steps count.
  writeFileSync(l.at('scripts/verify-release.sh'), '#!/bin/bash\n');
  const seen: string[] = [];
  for (let step = 1; ; step++) {
    rmSync(app, { recursive: true, force: true });
    rmSync(l.at('sudo.log'), { force: true });
    mkdirSync(join(app, 'old'), { recursive: true });
    l.bad(`cut ${step}`);
    if (l.run('install-mac.sh', image).status === 0) break;
    seen.push(standing(app));
    assert.ok(step < 20);
  }
  // Only the last step, the removal of the old one, comes after the exchange.
  assert.deepEqual(seen, [...Array<string>(seen.length - 1).fill('old'), 'new']);
  assert.deepEqual(readdirSync(l.at('Applications')), ['Xinu Host.app'], 'the next one tidied up');
});

test('install-check: an app left aside comes back first, even without an image', mac, (t) => {
  const l = lab(t);
  const app = l.at('Applications/Xinu Host.app');
  mkdirSync(l.at('Applications/.Xinu Host.old/old'), { recursive: true });
  const r = l.run('install-mac.sh', l.at('none.dmg'));
  assert.equal(r.status, 1);
  assert.match(r.text, /Xinu Host is back at its place/);
  assert.match(r.text, /there is no such image/);
  assert.equal(standing(app), 'old');
});

test('install-check: a second install waits for its turn', mac, (t) => {
  const l = lab(t);
  mkdirSync(l.at('Applications/.Xinu Host.old/old'), { recursive: true });
  const held = spawnSync(
    '/bin/bash',
    [
      '-c',
      'exec 8<"$1"; /usr/bin/lockf -s -t 0 8; "$2" "$3"',
      'test',
      l.at('Applications'),
      l.at('scripts/install-mac.sh'),
      l.at('none.dmg'),
    ],
    { encoding: 'utf8' },
  );
  assert.equal(held.status, 1);
  assert.match(held.stderr, /another install is running/);
  assert.deepEqual(readdirSync(l.at('Applications')), ['.Xinu Host.old'], 'it touched nothing');
});
