import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { KEPT_AS, Keychain, Replaceable } from '../../src/owner-setup/kept.ts';
import { sitting } from '../../src/owner-setup/sitting.ts';
import { scratchDir } from '../helpers.ts';
import { lab } from './lab.ts';
import { onMac } from '../../src/skips.ts';

/** Needs the `security` of a Mac. The jobs of the Mac app run these each time (`pnpm test:area owner-setup`). */
const mac = { skip: process.platform !== 'darwin' && onMac('needs a keychain') };
const security = (...args: string[]): string =>
  execFileSync('/usr/bin/security', args, { encoding: 'utf8', stdio: 'pipe' });

/** A keychain of this test alone. That of the person is never touched. */
function chainOf(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'xinu-keychain-'));
  const chain = join(dir, 'of-a-test.keychain-db');
  security('create-keychain', '-p', 'x', chain);
  t.after(() => {
    security('delete-keychain', chain);
    rmSync(dir, { recursive: true });
  });
  security('unlock-keychain', '-p', 'x', chain);
  return chain;
}

test('owner-setup.keychain: a Mac takes both packed certificates, each with its key', mac, async (t) => {
  const x = await lab(t);
  await sitting(x.outside);
  for (const name of ['testflight/XINU_DISTRIBUTION', 'release/XINU_DEVELOPER_ID']) {
    const [chain, file] = [chainOf(t), join(scratchDir(t), 'in.p12')];
    writeFileSync(file, Buffer.from(x.github.secrets.get(name) ?? '', 'base64'));
    security('import', file, '-k', chain, '-P', x.github.secrets.get(`${name}_PASSWORD`) ?? '');
    // An identity is a certificate and the key that belongs to it.
    assert.match(security('find-identity', chain), /1 identities found/, name);
  }
});

test(
  'owner-setup.keychain: what is kept comes back whole, is in no argument, and goes without a trace',
  mac,
  (t) => {
    const chain = chainOf(t);
    const kept = new Keychain(chain, { asks: false });
    assert.equal(kept.has(), false);
    // More than one part, and words that no command line would leave alone.
    const text = JSON.stringify({ long: randomBytes(20_000).toString('base64'), odd: '"\\ \n$HOME é' });
    kept.keep(text);
    assert.equal(kept.read(), text);
    assert.throws(() => kept.keep('another'), /is in the keychain already/);
    assert.ok(security('dump-keychain', chain).split(`"svce"<blob>="${KEPT_AS}"`).length > 5);
    // The newer model keys lie beside it, and neither takes anything from the other.
    const newer = new Keychain(chain, { asks: false, name: `${KEPT_AS}, newer model keys` });
    assert.equal(newer.has(), false);
    newer.keep('a newer key');
    assert.equal(kept.read(), text);
    kept.drop();
    assert.equal(kept.has(), false);
    assert.equal(newer.read(), 'a newer key');
    newer.drop();
    assert.ok(!security('dump-keychain', chain).includes(KEPT_AS));
    assert.throws(() => new Keychain('a"b', { asks: false }), /cannot be used/);
  },
);

test('owner-setup.keychain: half a copy is never taken for a whole one', mac, (t) => {
  const chain = chainOf(t);
  const kept = new Keychain(chain, { asks: false });
  // A part that cannot be written: one of its name is there, left behind by something else.
  security('add-generic-password', '-s', KEPT_AS, '-a', 'part 02', '-w', 'old', chain);
  const text = randomBytes(9_000).toString('base64');
  assert.throws(() => kept.keep(text), /did not take everything.*start the same line again/);
  assert.equal(kept.has(), false, 'the next start makes it again');
  kept.keep(text);
  assert.equal(kept.read(), text);
});

test(
  'owner-setup.keychain: a newer key takes the place of the older in a real keychain, and leaves nothing',
  mac,
  (t) => {
    const chain = chainOf(t);
    const places = ['place', 'on the way'].map((name) => new Keychain(chain, { asks: false, name })) as [
      Keychain,
      Keychain,
    ];
    const newer = new Replaceable(...places);
    newer.keep('one');
    newer.keep('two');
    assert.deepEqual([newer.read(), places[1].has()], ['two', false]);
    newer.drop();
    assert.ok(!security('dump-keychain', chain).includes('part 01'));
  },
);

test('owner-setup.keychain: no program may read the key before macOS has asked', mac, (t) => {
  /** Who may decrypt each item, as macOS lists it. */
  const mayRead = (asks: boolean): string => {
    const chain = chainOf(t);
    new Keychain(chain, { asks }).keep('a text');
    const items = security('dump-keychain', '-a', chain).split(/^keychain: /m);
    const key = items.find((i) => i.includes('"acct"<blob>="key"')) ?? assert.fail('no key');
    return key.split(/^ +entry \d+:/m).find((e) => /authorizations.*\bdecrypt\b/.test(e)) ?? assert.fail(key);
  };
  assert.match(mayRead(false), /\/usr\/bin\/security/);
  const guarded = mayRead(true);
  assert.match(guarded, /applications \(0\)/, guarded);
});
