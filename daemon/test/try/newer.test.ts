import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { TryStatus } from '@xinu/proto';
import { buildBundles } from '../../../tools/src/build.ts';
import { onMac } from '../../../tools/src/skips.ts';
import { systemClock } from '../../src/clock.ts';
import { TryChild, programOf, wayIn } from '../../src/try/child.ts';
import { TryFolder } from '../../src/try/folder.ts';
import { ownRuntime } from '../../src/tools/shell/runtime.ts';
import { until } from '../support/model-lab.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import { tempRoot } from '../support/temp-store.ts';
import { TRIES, inTry, refused, tryIsGone, tryIsOn, tryOut, tryStatus } from '../support/try-out.ts';
import { type Updating, takesPhone, updating } from '../support/updating.ts';
import { says } from '../support/used-daemon.ts';

/** A daemon of 1.0.0 that is offered 1.1.0. `laid`: the programs that a try-out was started from. */
async function offered(t: TestContext): Promise<{ u: Updating; laid: string[] }> {
  const laid: string[] = [];
  const tries = {
    ...TRIES,
    laid(program: string) {
      assert.ok(existsSync(program));
      laid.push(program);
      return TRIES.laid();
    },
  };
  return { u: await updating(t, [says('Yes.')], { tries }), laid };
}
const left = (u: Updating): string[] => {
  const folder = join(u.d.root, 'try');
  return existsSync(folder) ? readdirSync(folder) : [];
};
const ID = '0a1b2c3d';
/** The versions as which programs run on the copy of this daemon. */
const running = (u: Updating, program = ''): string[] =>
  execFileSync('ps', ['-axww', '-o', 'args='], { encoding: 'utf8' })
    .split('\n')
    .filter(
      (line) =>
        line.includes(join(u.d.root, 'try/')) &&
        line.trim().startsWith(program) &&
        !/^\/bin\/sh |sandbox-exec/.test(line),
    )
    .flatMap((line) => / --key \S+ --as (\S+) --try$/.exec(line.trim())?.[1] ?? []);
/** Until the one that was begun has ended in one way or the other. */
async function fell(u: Updating): Promise<TryStatus> {
  let now = await tryStatus(u.d.phone);
  for (const end = performance.now() + 30_000; now.state === 'making'; now = await tryStatus(u.d.phone))
    if (performance.now() > end) assert.fail('it does not end');
  return now;
}

test('try.newer: a release is tried on the copy before anybody signs for it, and nothing is installed', async (t) => {
  const { u, laid } = await offered(t);
  const { d } = u;
  const on = await tryOut(d, false, '1.1.0');
  assert.equal(on.version, '1.1.0');
  assert.deepEqual(running(u), ['1.1.0']);
  assert.deepEqual(laid, [join(d.root, 'try', 'build', 'daemon')]);
  // The real daemon asked for this one thing, stayed what it was, and works on.
  assert.deepEqual(u.asked, ['lay 1.1.0']);
  assert.equal(u.state(), undefined);
  assert.equal((await u.status()).current.version, '1.0.0');
  assert.equal(existsSync(join(d.root, 'update', 'staging', u.entry.sha256)), false);
  // A whole app that lies there could be opened by macOS itself, outside of the walls and as if it were installed.
  assert.deepEqual(readdirSync(join(d.root, 'try', 'build')), ['daemon']);
  await d.phone.call('GET', inTry(d, '/snapshot'));

  // Another one while it is there would have to end it first.
  await refused(d.phone.change('POST', '/try', { model: false, version: '1.2.0' }), 'conflict', 'try_there');

  // It goes on after a start of the same build, with the app that lies there. After the update it is over.
  const next = await u.asBefore(Promise.resolve());
  takesPhone(next, d);
  assert.equal((await tryIsOn(next)).version, '1.1.0');
  assert.equal(u.shelf.images(), 1);
  await next.stop();
  const updated = await u.asNew();
  takesPhone(updated, d);
  // Its parts begin one after another.
  assert.equal(await updated.host.need('try'), 'ready');
  await until('it is gone', () => left(u).length === 0);
  assert.equal((await tryStatus(updated.phone)).state, 'none');
});

/** The runtime of this test stands alone, as the one that ships. That of a package manager has libraries beside it. */
const ALONE = {
  skip:
    ON_MAC.skip ||
    (ownRuntime().libraries.length > 0 &&
      onMac('this Node has libraries beside it, and the one that ships has none')),
};

test('try.newer: the program in the app of a release comes up in its walls', ALONE, async (t) => {
  // Without `laid`: it is started as each one is that ships.
  const { open, program, free, reserve } = TRIES;
  const u = await updating(t, [says('Yes.')], { tries: { open, program, free, reserve } });
  u.check.lays = async (folder) => {
    const { starts = '' } = programOf(folder);
    await buildBundles({ kind: 'release', outDir: folder });
    copyFileSync(process.execPath, starts);
  };
  await tryOut(u.d, false, '1.1.0');
  const laid = realpathSync(join(u.d.root, 'try', 'build', 'daemon'));
  assert.equal(running(u, join(laid, 'xinud')).length, 1);
  await u.d.phone.call('GET', inTry(u.d, '/snapshot'));
});

test('try.newer: only the release that is offered now is fetched', async (t) => {
  const { u } = await offered(t);
  const asks = (version: string): Promise<unknown> =>
    u.d.phone.change('POST', '/try', { model: false, version });
  await refused(asks('1.2.0'), 'approval_mismatch');
  await refused(asks('1.0.0'), 'approval_mismatch');
  assert.equal(u.shelf.images(), 0);
  assert.equal((await tryStatus(u.d.phone)).state, 'none');
});

test('try.newer: a build that is not ours is never started, and the owner reads why', async (t) => {
  const { u, laid } = await offered(t);
  const { entry, shelf, check, d } = u;
  const image = 'objects.githubusercontent.com/1.1.0/Xinu-Host.dmg';
  const proof = `${image}.sigstore.json`;
  const good = shelf.proof(entry);
  const cases: { fault: TryStatus['fault']; lies: () => void; refuses?: string }[] = [
    { fault: 'not_reached', lies: () => shelf.web.set(proof, { status: 503 }) },
    { fault: 'not_ours', lies: () => shelf.web.set(proof, { body: shelf.proof(entry, { commit: 'x' }) }) },
    { fault: 'not_ours', lies: () => shelf.web.set(proof, { body: good }), refuses: 'bad_signature' },
    { fault: 'macos_old', lies: () => undefined, refuses: 'macos_old' },
    // The last one, as from here on the true image is not there any more.
    { fault: 'not_ours', lies: () => shelf.web.set(image, { body: randomBytes(entry.size) }) },
  ];
  for (const c of cases) {
    c.lies();
    if (c.refuses === undefined) delete check.refuses;
    else check.refuses = c.refuses;
    await d.phone.change('POST', '/try', { model: false, version: '1.1.0' });
    const { state, fault } = await fell(u);
    assert.deepEqual([state, fault], ['none', c.fault]);
    assert.deepEqual(left(u), []);
  }
  assert.deepEqual([laid, running(u)], [[], []]);
});

test('try.newer: the app of a release is started again only while it is still the one that was checked', async (t) => {
  const { u, laid } = await offered(t);
  u.check.lays = (folder) => Promise.resolve(writeFileSync(join(folder, 'xinud.mjs'), 'as it was checked'));
  await tryOut(u.d, false, '1.1.0');
  assert.equal(laid.length, 1);
  await u.d.stop();
  // As long as before, so that no size tells.
  writeFileSync(join(u.d.root, 'try', 'build', 'daemon', 'xinud.mjs'), 'as it was CHECKED');
  const next = await u.asBefore(Promise.resolve());
  takesPhone(next, u.d);
  assert.equal(await next.host.need('try'), 'ready');
  await until('it is gone', () => left(u).length === 0);
  const { state, fault } = await tryIsGone(next);
  assert.deepEqual([state, fault], ['none', 'not_ours']);
  assert.deepEqual([laid.length, running(u)], [1, []]);
});

test('try.newer: "Delete" while the build is being checked leaves nothing, and starts nothing', async (t) => {
  const { u, laid } = await offered(t);
  const { phone } = u.d;
  let goesOn = (): void => undefined;
  u.check.hold = new Promise((resolve) => (goesOn = resolve));
  await phone.change('POST', '/try', { model: false, version: '1.1.0' });
  await until('the build is being checked', () => u.asked.includes('lay 1.1.0'));
  await phone.change('DELETE', '/try');
  // Xinu Host still lays it there. Until that is over nobody is told that nothing is left.
  assert.equal((await tryStatus(phone)).state, 'removing');
  goesOn();
  await tryIsGone(u.d);
  assert.deepEqual(left(u), []);
  assert.deepEqual(laid, []);
  assert.equal(new TryFolder(u.d.root).note(), null);
});

/**
 * The build that is tried is newer than the one that starts it, so these words are never changed: what is on an owner's Mac
 * says them to every build that comes (docs/MAINTAIN.md).
 */
test('try.newer: an older Xinu Bot starts a newer one with these words, for ever', async (t) => {
  const folder = new TryFolder(tempRoot(t));
  const data = realpathSync(await folder.begin(ID));
  const support = join(import.meta.dirname, '..', 'support');
  const child = new TryChild({
    ...{ data, door: folder.door, key: 'ab12', version: '9.9.9', clock: systemClock },
    program: { main: join(support, 'says-words.ts'), folder: support, bare: true },
  });
  await child.ended;
  assert.deepEqual(JSON.parse(readFileSync(join(data, 'words.json'), 'utf8')), [
    ...['--data', data, '--door', join(data, '..', 'model.sock')],
    ...['--key', 'ab12', '--as', '9.9.9', '--try'],
  ]);
  assert.equal(wayIn('/a/try/model.sock'), '/a/try/gateway.sock');
  const daemon = '/a/build/daemon';
  assert.deepEqual(programOf(daemon), {
    ...{ folder: daemon, main: `${daemon}/xinud.mjs`, starts: `${daemon}/xinud` },
    runtime: ['--disable-sigusr1'],
  });
});
