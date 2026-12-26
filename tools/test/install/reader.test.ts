import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { pinnedTools } from '../../src/fetch-tools.ts';
import { sha256 } from '../../src/host-app.ts';
import { ROOT } from '../../src/lib.ts';
import { READER, lab, mac } from './lab.ts';

/** A Mac that has no reader yet. */
function without(t: TestContext) {
  const l = lab(t);
  rmSync(l.at('Shared/Xinu Bot'), { recursive: true });
  return {
    ...l,
    client: () => l.image('clientMac'),
    image: l.image('host'),
    app: l.at('Applications/Xinu Host.app'),
  };
}

test('install-reader: the installer names the file that is pinned', () => {
  const text = readFileSync(join(ROOT, 'scripts/install-mac.sh'), 'utf8');
  const pin = pinnedTools().find((p) => p.name === 'qwen3.5-4b');
  assert.ok(pin !== undefined);
  assert.ok(text.includes(`\nREADER_URL=${pin.url}\n`) && text.includes(`\nREADER_SHA=${pin.sha256}\n`));
  assert.match(text, /^MODELS="\$LIBRARY\/Application Support\/Xinu Bot\/models"$/m);
  // The daemon looks where this puts it, for the same file.
  const daemon = readFileSync(join(ROOT, 'daemon/src/vault/reader/pinned.ts'), 'utf8');
  assert.ok(daemon.includes("'/Library/Application Support/Xinu Bot/models'") && daemon.includes(pin.sha256));
});

test('install-reader: it is fetched once, goes on where it stopped, and belongs to root', mac, (t) => {
  const l = without(t);
  l.bad('offline');
  const cut = l.run('install-mac.sh', l.image);
  assert.equal(cut.status, 1);
  assert.match(cut.text, /could not be fetched whole. Nothing was installed. Run this again/);
  assert.ok(!existsSync(l.app) && !existsSync(l.at('sudo.log')), 'nobody was asked for a password');

  l.bad('');
  const r = l.run('install-mac.sh', l.image);
  assert.equal(r.status, 0, r.text);
  assert.equal(readFileSync(l.kept, 'utf8'), READER);
  assert.equal(statSync(l.kept).mode & 0o777, 0o644);
  assert.deepEqual(readdirSync(join(l.kept, '..')).length, 1);
  assert.ok(!existsSync(l.at('Caches/xinu-install')), 'no second copy stays');
  const steps = readFileSync(l.at('sudo.log'), 'utf8').split('\n');
  const owned = steps.findIndex((s) => s.startsWith(`/usr/sbin/chown root:wheel ${l.kept}.new`));
  const placed = steps.findIndex((s) => s.startsWith(`/bin/mv -f ${l.kept}.new ${l.kept}`));
  assert.ok(owned >= 0 && placed > owned, steps.join('\n'));

  // An update of the app leaves it alone and asks nobody for it.
  const asked = readFileSync(l.at('curl.log'), 'utf8');
  assert.match(asked, /--proto =https .*--continue-at - /);
  assert.equal(l.run('install-mac.sh', l.image).status, 0);
  assert.equal(readFileSync(l.at('curl.log'), 'utf8'), asked);
});

test('install-reader: another file is never put in place, wherever it comes from', mac, (t) => {
  const l = without(t);
  l.bad('another reader');
  assert.match(l.run('install-mac.sh', l.image).text, /not the reader of this release, and it was deleted/);
  assert.deepEqual(readdirSync(l.at('Caches/xinu-install')), []);
  const copy = l.at('copy.gguf');
  writeFileSync(copy, 'something else');
  assert.match(l.run('install-mac.sh', '--reader', copy, l.image).text, /is not the reader of this release/);
  l.bad('full');
  assert.match(l.run('install-mac.sh', l.image).text, /2 GB to spare/);
  assert.ok(!existsSync(l.app) && !existsSync(l.kept) && !existsSync(l.at('sudo.log')));
});

test('install-reader: a copy from a disk needs no network, and one can do without', mac, (t) => {
  const l = without(t);
  const none = l.run('install-mac.sh', '--no-reader', l.image);
  assert.equal(none.status, 0, none.text);
  assert.ok(existsSync(l.app) && !existsSync(l.kept));
  const copy = l.at('the-reader');
  assert.match(l.run('install-mac.sh', '--reader', copy, '--no-reader', l.image).text, /usage/);
  const r = l.run('install-mac.sh', '--reader', copy, l.image);
  assert.equal(r.status, 0, r.text);
  assert.equal(readFileSync(l.kept, 'utf8'), READER);
  assert.ok(existsSync(copy), 'the copy on the disk stays');
  assert.ok(!existsSync(l.at('curl.log')));
  assert.match(l.run('install-mac.sh', '--reader', copy, l.client()).text, /takes no --reader/);
});

test(
  'install-reader: only what is still to be fetched has to find room, and the dry run says how much that is',
  mac,
  (t) => {
    const l = without(t);
    const [MB, SPARE] = [1_000_000, 2 * 1024 * 1024];
    const copy = l.at('the-reader');
    writeFileSync(copy, 'r'.repeat(6 * MB));
    const script = l.at('scripts/install-mac.sh');
    const text = readFileSync(script, 'utf8');
    writeFileSync(
      script,
      text
        .replace(/^READER_SHA=.*$/m, `READER_SHA=${sha256(copy)}`)
        .replace(/^READER_SIZE=.*$/m, `READER_SIZE=${String(6 * MB)}`),
    );
    mkdirSync(l.at('Caches/xinu-install'));
    const part = l.at('Caches/xinu-install', `${sha256(copy)}.part`);
    const dry = (...words: string[]) => l.run('install-mac.sh', '--dry-run', ...words, l.image);
    /** Kilobytes on the disk of macOS above the 2 GB to spare, and on that of the account where it is another one. */
    const free = (above: number, account = ''): void =>
      writeFileSync(l.at('free'), `${String(SPARE + above)} ${account}\n`);
    const [ALL, REST] = [Math.floor((6 * MB) / 1024), Math.floor((2 * MB) / 1024)];

    free(ALL + 1);
    assert.match(dry().text, /would fetch 6 MB, the reader, from /);
    free(ALL);
    assert.match(dry().text, /needs 6 MB and 2 GB to spare/);

    // Two thirds of it are there.
    writeFileSync(part, readFileSync(copy).subarray(0, 4 * MB));
    free(REST + 1);
    assert.match(dry().text, /would fetch 2 MB, the rest of the reader, from /);
    free(REST);
    assert.match(dry().text, /needs 2 MB and 2 GB to spare/);
    // Another disk gives no block away, so there the whole of it needs room, and here the rest.
    free(ALL, String(REST + 1));
    assert.match(dry().text, /needs 6 MB and 2 GB to spare/);
    free(ALL + 1, String(REST));
    assert.match(dry().text, /needs 2 MB on the disk of /);
    free(ALL + 1, String(REST + 1));
    assert.match(dry().text, /would fetch 2 MB/);

    // All of it, from a try in which nobody gave the password.
    writeFileSync(part, readFileSync(copy));
    free(1);
    const whole = dry();
    assert.equal(whole.status, 0, whole.text);
    assert.doesNotMatch(whole.text, /fetch/);
    assert.match(whole.text, /would put the reader at /);
    // A copy on a disk without room is only read.
    free(ALL + 1, '0');
    rmSync(part);
    const other = l.at('Caches/copy.gguf');
    writeFileSync(other, readFileSync(copy));
    assert.equal(dry('--reader', other).status, 0);

    // As long as the reader, and another file: it goes, and all is fetched.
    writeFileSync(part, readFileSync(copy));
    truncateSync(part, MB);
    truncateSync(part, 6 * MB);
    free(ALL + 1);
    assert.match(dry().text, /would fetch 6 MB, the reader, from /);
    const r = l.run('install-mac.sh', l.image);
    assert.equal(r.status, 0, r.text);
    assert.ok(readFileSync(join(l.kept, '..', `${sha256(copy)}.gguf`)).equals(readFileSync(copy)));
  },
);

test('install-reader: --no-reader says that one which is there stays in use', mac, (t) => {
  const l = lab(t);
  const image = l.image('host');
  for (const words of [['--dry-run'], []]) {
    const r = l.run('install-mac.sh', ...words, '--no-reader', image);
    assert.equal(r.status, 0, r.text);
    assert.match(r.text, /the reader is on this Mac already, and it stays in use/);
    assert.doesNotMatch(r.text, /without the reader/);
  }
  assert.ok(existsSync(l.kept));
  rmSync(l.kept);
  assert.match(
    l.run('install-mac.sh', '--dry-run', '--no-reader', image).text,
    /without the reader, as you said/,
  );
});
