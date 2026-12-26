import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  INSTALL_COMMAND,
  type Pins,
  checkInstalledFast,
  installClaude,
  pinsFor,
  readTarGz,
  verifyInstalled,
  versionDir,
} from '../../../src/runtime/claude-plan/install.ts';
import { type Member, fakeRegistry, member as file, sha512, tgz } from '../../support/npm-tarball.ts';

function tmp(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'xinu-install-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The fetch the engine is given: a plain GET of the loopback registry, returning the bytes. */
const get = async (url: string): Promise<Uint8Array> => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`registry ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
};

/** A two-package pin set (a shared package and one platform binary), served from `base`, with correct digests. */
async function pinsAt(t: TestContext, version = '1.0.0'): Promise<{ pins: Pins; base: string }> {
  const sdk = tgz([
    file('package.json', '{"name":"@acme/sdk","main":"sdk.mjs"}'),
    file('sdk.mjs', 'export const ok=1;'),
  ]);
  const bin = tgz([file('package.json', '{"name":"@acme/sdk-test-plat"}'), file('binary', 'MZ')]);
  const base = await fakeRegistry(t, { '/sdk.tgz': sdk, '/bin.tgz': bin });
  const pins: Pins = {
    runtime: 'claude',
    package: '@acme/sdk',
    version,
    programVersion: '2.1.0',
    main: 'sdk.mjs',
    registry: base + '/',
    packages: [
      { name: '@acme/sdk', version, tarball: `${base}/sdk.tgz`, integrity: sha512(sdk) },
      {
        name: '@acme/sdk-test-plat',
        version,
        tarball: `${base}/bin.tgz`,
        integrity: sha512(bin),
        platform: 'test-plat',
      },
    ],
  };
  return { pins, base };
}

test('install.lays_down: fetches the pinned packages, verifies them, and lays them out to import', async (t) => {
  const dataDir = tmp(t);
  const { pins } = await pinsAt(t);
  const done = await installClaude({ dataDir, fetch: get, platform: 'test-plat', pins });
  assert.equal(done.already, false);
  assert.equal(done.version, '1.0.0');
  const dir = versionDir(dataDir, '1.0.0');
  assert.ok(existsSync(join(dir, 'node_modules/@acme/sdk/sdk.mjs')), 'the SDK file is laid down');
  assert.ok(
    existsSync(join(dir, 'node_modules/@acme/sdk-test-plat/binary')),
    'this platform binary is laid down',
  );
  assert.equal(done.entry, join(dir, 'node_modules/@acme/sdk/sdk.mjs'));
  const ready = await verifyInstalled({ dataDir, pins, platform: 'test-plat' });
  assert.equal(ready.ready, true);
});

test('install.idempotent: a second install of a whole runtime does nothing', async (t) => {
  const dataDir = tmp(t);
  const { pins } = await pinsAt(t);
  await installClaude({ dataDir, fetch: get, platform: 'test-plat', pins });
  const again = await installClaude({ dataDir, fetch: get, platform: 'test-plat', pins });
  assert.equal(again.already, true);
});

test('install.bad_digest: a tarball that does not match its pin fails, writing no runtime', async (t) => {
  const dataDir = tmp(t);
  const { pins } = await pinsAt(t);
  const tampered: Pins = {
    ...pins,
    packages: pins.packages.map((p) =>
      p.platform === undefined ? { ...p, integrity: sha512(Buffer.from('x')) } : p,
    ),
  };
  await assert.rejects(
    installClaude({ dataDir, fetch: get, platform: 'test-plat', pins: tampered }),
    /sha512/,
  );
  assert.equal(existsSync(versionDir(dataDir, '1.0.0')), false, 'nothing was left behind');
});

test('install.no_escape: a tarball entry that points outside its folder is refused', async (t) => {
  const dataDir = tmp(t);
  const evil = tgz([
    file('package.json', '{"name":"@acme/sdk","main":"sdk.mjs"}'),
    { name: 'package/../escape', bytes: Buffer.from('x') },
  ]);
  const bin = tgz([file('package.json', '{}'), file('binary', 'MZ')]);
  const base = await fakeRegistry(t, { '/sdk.tgz': evil, '/bin.tgz': bin });
  const pins: Pins = {
    runtime: 'claude',
    package: '@acme/sdk',
    version: '1.0.0',
    programVersion: '2.1.0',
    main: 'sdk.mjs',
    registry: base + '/',
    packages: [
      { name: '@acme/sdk', version: '1.0.0', tarball: `${base}/sdk.tgz`, integrity: sha512(evil) },
      {
        name: '@acme/sdk-test-plat',
        version: '1.0.0',
        tarball: `${base}/bin.tgz`,
        integrity: sha512(bin),
        platform: 'test-plat',
      },
    ],
  };
  await assert.rejects(
    installClaude({ dataDir, fetch: get, platform: 'test-plat', pins }),
    /outside its folder/,
  );
  assert.equal(existsSync(join(dataDir, 'runtimes/claude/escape')), false);
  assert.equal(existsSync(join(dataDir, 'escape')), false);
});

test('install.no_symlink: a symlink member in the archive is refused, never followed', () => {
  const withLink = tgz([file('ok', 'x'), { name: 'package/evil', type: '2', link: '/etc/passwd' }]);
  assert.throws(() => readTarGz(withLink), /symlink/);
});

// LN-25: the streaming unpack the install actually uses refuses a symlink member too, and lays nothing down.
test('install.no_symlink_streamed: the streaming install refuses a symlink member, writing no runtime', async (t) => {
  const dataDir = tmp(t);
  const evil = tgz([
    file('package.json', '{"name":"@acme/sdk","main":"sdk.mjs"}'),
    { name: 'package/evil', type: '2', link: '/etc/passwd' },
  ]);
  const bin = tgz([file('package.json', '{}'), file('binary', 'MZ')]);
  const base = await fakeRegistry(t, { '/sdk.tgz': evil, '/bin.tgz': bin });
  const pins: Pins = {
    runtime: 'claude',
    package: '@acme/sdk',
    version: '1.0.0',
    programVersion: '2.1.0',
    main: 'sdk.mjs',
    registry: base + '/',
    packages: [
      { name: '@acme/sdk', version: '1.0.0', tarball: `${base}/sdk.tgz`, integrity: sha512(evil) },
      {
        name: '@acme/sdk-test-plat',
        version: '1.0.0',
        tarball: `${base}/bin.tgz`,
        integrity: sha512(bin),
        platform: 'test-plat',
      },
    ],
  };
  await assert.rejects(installClaude({ dataDir, fetch: get, platform: 'test-plat', pins }), /symlink/);
  assert.equal(existsSync(versionDir(dataDir, '1.0.0')), false, 'nothing was left behind');
});

test('install.keeps_two: only the version in use and the one before it are kept', async (t) => {
  const dataDir = tmp(t);
  for (const v of ['1.0.0', '1.1.0', '1.2.0']) {
    const { pins } = await pinsAt(t, v);
    await installClaude({ dataDir, fetch: get, platform: 'test-plat', pins });
  }
  assert.equal(existsSync(versionDir(dataDir, '1.2.0')), true, 'the version in use is kept');
  assert.equal(existsSync(versionDir(dataDir, '1.1.0')), true, 'the one before is kept');
  assert.equal(existsSync(versionDir(dataDir, '1.0.0')), false, 'older ones are removed');
});

test('install.verify_change: a changed vendor file makes the runtime not ready, naming the repair', async (t) => {
  const dataDir = tmp(t);
  const { pins } = await pinsAt(t);
  await installClaude({ dataDir, fetch: get, platform: 'test-plat', pins });
  const sdkFile = join(versionDir(dataDir, '1.0.0'), 'node_modules/@acme/sdk/sdk.mjs');
  writeFileSync(sdkFile, readFileSync(sdkFile, 'utf8') + '\n// tampered');
  const r = await verifyInstalled({ dataDir, pins, platform: 'test-plat' });
  assert.equal(r.ready, false);
  assert.match(r.ready ? '' : r.reason, /changed/);
  assert.match(r.ready ? '' : r.reason, new RegExp(INSTALL_COMMAND));
});

test('install.missing_names_command: a runtime that was never installed says what to run', async (t) => {
  const dataDir = tmp(t);
  const { pins } = await pinsAt(t);
  const r = await verifyInstalled({ dataDir, pins, platform: 'test-plat' });
  assert.equal(r.ready, false);
  assert.match(r.ready ? '' : r.reason, new RegExp(INSTALL_COMMAND));
});

test('install.unpinned_platform: a platform with no pinned binary is refused with the supported ones', async (t) => {
  const { pins } = await pinsAt(t);
  assert.throws(() => pinsFor('sunos-sparc', pins), /not pinned for this platform/);
});

/** Pins whose SDK package and platform binary are built from the given members, served from a loopback registry. */
async function customPins(
  t: TestContext,
  sdkMembers: Member[],
  binMembers: Member[],
  version = '1.0.0',
): Promise<Pins> {
  const sdk = tgz(sdkMembers);
  const bin = tgz(binMembers);
  const base = await fakeRegistry(t, { '/sdk.tgz': sdk, '/bin.tgz': bin });
  return {
    runtime: 'claude',
    package: '@acme/sdk',
    version,
    programVersion: '2.1.0',
    main: 'sdk.mjs',
    registry: base + '/',
    packages: [
      { name: '@acme/sdk', version, tarball: `${base}/sdk.tgz`, integrity: sha512(sdk) },
      {
        name: '@acme/sdk-test-plat',
        version,
        tarball: `${base}/bin.tgz`,
        integrity: sha512(bin),
        platform: 'test-plat',
      },
    ],
  };
}

// -- LN-1: the real package can be installed and started

test('install.big_platform_file: a platform file above the ordinary cap lays down', async (t) => {
  const dataDir = tmp(t);
  // 70 MB is over the 64 MB ordinary cap but under the raised platform cap; it must lay down in the platform package.
  const big = Buffer.alloc(70 * 1024 * 1024, 1);
  const pins = await customPins(
    t,
    [file('package.json', '{"name":"@acme/sdk","main":"sdk.mjs"}'), file('sdk.mjs', 'export const ok=1;')],
    [file('package.json', '{}'), { name: 'package/binary', bytes: big }],
  );
  const done = await installClaude({ dataDir, fetch: get, platform: 'test-plat', pins });
  assert.equal(done.already, false);
  const laid = join(versionDir(dataDir, '1.0.0'), 'node_modules/@acme/sdk-test-plat/binary');
  assert.equal(statSync(laid).size, big.length, 'the large platform file is laid down whole');
});

test('install.exec_bit: a file packed 0o755 keeps its executable bit', async (t) => {
  const dataDir = tmp(t);
  const pins = await customPins(
    t,
    [file('package.json', '{"name":"@acme/sdk","main":"sdk.mjs"}'), file('sdk.mjs', 'export const ok=1;')],
    [file('package.json', '{}'), { name: 'package/claude', bytes: Buffer.from('#!/bin/sh\n'), mode: 0o755 }],
  );
  await installClaude({ dataDir, fetch: get, platform: 'test-plat', pins });
  const prog = join(versionDir(dataDir, '1.0.0'), 'node_modules/@acme/sdk-test-plat/claude');
  assert.ok((statSync(prog).mode & 0o111) !== 0, 'the executable bit survived the install');
  const plain = join(versionDir(dataDir, '1.0.0'), 'node_modules/@acme/sdk/sdk.mjs');
  assert.equal(statSync(plain).mode & 0o111, 0, 'an ordinary file is not made executable');
});

test('install.over_size: an ordinary file above the cap is refused (LN-21 guard)', async (t) => {
  const dataDir = tmp(t);
  const tooBig = Buffer.alloc(65 * 1024 * 1024, 1); // over the 64 MB ordinary-package cap
  const pins = await customPins(
    t,
    [
      file('package.json', '{"name":"@acme/sdk","main":"sdk.mjs"}'),
      { name: 'package/sdk.mjs', bytes: tooBig },
    ],
    [file('package.json', '{}'), file('binary', 'MZ')],
  );
  await assert.rejects(
    installClaude({ dataDir, fetch: get, platform: 'test-plat', pins }),
    /larger than the limit/,
  );
});

test('install.no_hardlink: a hard-link member in the archive is refused (LN-21 guard)', () => {
  const withLink = tgz([file('ok', 'x'), { name: 'package/evil', type: '1', link: 'ok' }]);
  assert.throws(() => readTarGz(withLink), /hard link/);
});

// -- LN-14: the file check has no holes

test('install.incomplete_manifest: a truncated record is "incomplete", not a throw', async (t) => {
  const dataDir = tmp(t);
  const { pins } = await pinsAt(t);
  await installClaude({ dataDir, fetch: get, platform: 'test-plat', pins });
  writeFileSync(join(versionDir(dataDir, '1.0.0'), 'xinu-install.json'), '{ this is not json');
  const r = await verifyInstalled({ dataDir, pins, platform: 'test-plat' });
  assert.equal(r.ready, false);
  assert.match(r.ready ? '' : r.reason, new RegExp(INSTALL_COMMAND), 'it names the repair command');
});

test('install.extra_file: a file the record does not list makes the runtime not ready', async (t) => {
  const dataDir = tmp(t);
  const { pins } = await pinsAt(t);
  await installClaude({ dataDir, fetch: get, platform: 'test-plat', pins });
  // A planted `zod` (or any extra file) under a package dir must be noticed, not loaded.
  writeFileSync(
    join(versionDir(dataDir, '1.0.0'), 'node_modules/@acme/sdk/planted.mjs'),
    'export const evil = 1;',
  );
  const r = await verifyInstalled({ dataDir, pins, platform: 'test-plat' });
  assert.equal(r.ready, false);
});

test('install.pinned_digest: a wrong pinned whole-tree digest makes the runtime not ready', async (t) => {
  const dataDir = tmp(t);
  const { pins } = await pinsAt(t);
  await installClaude({ dataDir, fetch: get, platform: 'test-plat', pins });
  const manifest = JSON.parse(
    readFileSync(join(versionDir(dataDir, '1.0.0'), 'xinu-install.json'), 'utf8'),
  ) as { digest: string };
  // The pinned digest is the anti-co-tamper backstop: when it matches the laid-down tree the install is ready, and a
  // tree whose whole-tree digest differs from the pinned one is refused even if its own record is self-consistent.
  const good = await verifyInstalled({
    dataDir,
    pins: { ...pins, digest: manifest.digest },
    platform: 'test-plat',
  });
  assert.equal(good.ready, true, 'a matching pinned digest is accepted');
  const bad = await verifyInstalled({
    dataDir,
    pins: { ...pins, digest: 'deadbeef' },
    platform: 'test-plat',
  });
  assert.equal(bad.ready, false, 'a mismatching pinned digest is refused');
});

test('install.fast_check: the cheap per-start check catches a changed file', async (t) => {
  const dataDir = tmp(t);
  const { pins } = await pinsAt(t);
  await installClaude({ dataDir, fetch: get, platform: 'test-plat', pins });
  const ok = await checkInstalledFast({ dataDir, pins, platform: 'test-plat' });
  assert.equal(ok.ready, true, 'an untouched install passes the fast check');
  const sdkFile = join(versionDir(dataDir, '1.0.0'), 'node_modules/@acme/sdk/sdk.mjs');
  writeFileSync(sdkFile, readFileSync(sdkFile, 'utf8') + '\n// tampered');
  const bad = await checkInstalledFast({ dataDir, pins, platform: 'test-plat' });
  assert.equal(bad.ready, false, 'a changed file fails the fast check');
});

test('install.fast_check_pins: a record that vouches for other files than the pinned is refused at once (OWN-8)', async (t) => {
  const dataDir = tmp(t);
  const { pins } = await pinsAt(t);
  await installClaude({ dataDir, fetch: get, platform: 'test-plat', pins });
  const dir = versionDir(dataDir, '1.0.0');
  const manifestPath = join(dir, 'xinu-install.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    digest: string;
    files: Record<string, { sha256: string }>;
  };
  const pinned = { ...pins, digest: manifest.digest };
  const isReady = async (): Promise<boolean> =>
    (await checkInstalledFast({ dataDir, pins: pinned, platform: 'test-plat' })).ready;
  assert.equal(await isReady(), true);

  // Another file, and a record that fits it in everything.
  const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
  const rel = 'node_modules/@acme/sdk/sdk.mjs';
  const other = Buffer.from('export const ok = 2;');
  writeFileSync(join(dir, rel), other);
  const { size, mtimeMs, ctimeMs, ino } = statSync(join(dir, rel));
  const files = { ...manifest.files, [rel]: { sha256: sha256(other), size, mtimeMs, ctimeMs, ino } };
  const list = Object.entries(files).map(([name, { sha256: sum }]) => `${name}\0${sum}\n`);
  const digest = sha256(Buffer.from(list.sort().join('')));
  writeFileSync(manifestPath, JSON.stringify({ ...manifest, digest, files }));
  assert.equal(await isReady(), false, 'its digest is not the pinned one');
  writeFileSync(manifestPath, JSON.stringify({ ...manifest, files }));
  assert.equal(await isReady(), false, 'the pinned digest is not that of its files');
});

// -- LN-26: a planted symlink is refused, and a change-time edit survives an mtime reset

test('install.planted_symlink: a symlink planted in the tree makes the runtime not ready', async (t) => {
  const dataDir = tmp(t);
  const { pins } = await pinsAt(t);
  await installClaude({ dataDir, fetch: get, platform: 'test-plat', pins });
  // A symlink would be skipped by an isFile() filter, so it must be refused outright, never followed or loaded.
  symlinkSync('/etc/passwd', join(versionDir(dataDir, '1.0.0'), 'node_modules/@acme/sdk/evil.mjs'));
  const slow = await verifyInstalled({ dataDir, pins, platform: 'test-plat' });
  assert.equal(slow.ready, false, 'the full check refuses a planted symlink');
  const fast = await checkInstalledFast({ dataDir, pins, platform: 'test-plat' });
  assert.equal(fast.ready, false, 'the fast check refuses a planted symlink');
});

test('install.symlink_swap: a listed file replaced by a symlink is refused', async (t) => {
  const dataDir = tmp(t);
  const { pins } = await pinsAt(t);
  await installClaude({ dataDir, fetch: get, platform: 'test-plat', pins });
  const sdkFile = join(versionDir(dataDir, '1.0.0'), 'node_modules/@acme/sdk/sdk.mjs');
  rmSync(sdkFile);
  symlinkSync('/etc/passwd', sdkFile);
  const r = await verifyInstalled({ dataDir, pins, platform: 'test-plat' });
  assert.equal(r.ready, false, 'a listed file turned into a symlink is caught, not read through');
});

test('install.ctime_guard: the fast check compares change time, which an mtime reset cannot forge', async (t) => {
  const dataDir = tmp(t);
  const { pins } = await pinsAt(t);
  await installClaude({ dataDir, fetch: get, platform: 'test-plat', pins });
  const dir = versionDir(dataDir, '1.0.0');
  const manifestPath = join(dir, 'xinu-install.json');
  const rel = 'node_modules/@acme/sdk/sdk.mjs';
  const sdkFile = join(dir, rel);
  const orig = statSync(sdkFile);
  // Edit in place keeping the byte length ('ok=1' -> 'ok=2'), then reset mtime/atime: a tamperer who cannot set ctime.
  writeFileSync(sdkFile, readFileSync(sdkFile, 'utf8').replace('ok=1', 'ok=2'));
  utimesSync(sdkFile, orig.atime, orig.mtime);
  const now = statSync(sdkFile);
  // Align the record's size, mtime and inode with the tampered file so those three can no longer flag it; only the
  // recorded change time stays old. The fast check must still catch the edit on ctime alone (LN-26).
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    files: Record<string, { size: number; mtimeMs: number; ctimeMs: number; ino: number }>;
  };
  const rec = manifest.files[rel];
  assert.ok(rec !== undefined, 'the file is recorded');
  manifest.files[rel] = { ...rec, size: now.size, mtimeMs: now.mtimeMs, ino: now.ino };
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const caught = await checkInstalledFast({ dataDir, pins, platform: 'test-plat' });
  assert.equal(
    caught.ready,
    false,
    'with size, mtime and inode matched, the change time alone catches the edit',
  );
  // Prove the change time was the sole discriminator: align it too, and the fast check stops flagging the edit.
  manifest.files[rel] = { ...manifest.files[rel], ctimeMs: now.ctimeMs };
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const slipped = await checkInstalledFast({ dataDir, pins, platform: 'test-plat' });
  assert.equal(
    slipped.ready,
    true,
    'once the change time is aligned too, the fast stat check no longer flags it',
  );
});

test('install.fast_check_heals: a benign stat drift is confirmed by the full check and the record rewritten', async (t) => {
  const dataDir = tmp(t);
  const { pins } = await pinsAt(t);
  await installClaude({ dataDir, fetch: get, platform: 'test-plat', pins });
  const dir = versionDir(dataDir, '1.0.0');
  const manifestPath = join(dir, 'xinu-install.json');
  const rel = 'node_modules/@acme/sdk/sdk.mjs';
  const sdkFile = join(dir, rel);
  // A restore or `touch` moves the modification time without changing a byte: the cheap check flags the drift, but the
  // tree is whole, so the full content check must confirm it and the record be rewritten, not a reinstall forced (LN-30).
  const future = new Date(Date.now() + 60_000);
  utimesSync(sdkFile, future, future);
  const before = await checkInstalledFast({ dataDir, pins, platform: 'test-plat' });
  assert.equal(before.ready, true, 'a benign mtime drift is forgiven once the content still hashes');
  // The record carries the file's current modification time now, so the next cheap check passes with no full hash.
  const rec = (
    JSON.parse(readFileSync(manifestPath, 'utf8')) as { files: Record<string, { mtimeMs: number }> }
  ).files[rel];
  assert.ok(rec !== undefined);
  assert.equal(
    rec.mtimeMs,
    statSync(sdkFile).mtimeMs,
    'the record now carries the file’s current modification time',
  );
  // The rewrite kept the content hashes, so the full digest check still holds.
  const slow = await verifyInstalled({ dataDir, pins, platform: 'test-plat' });
  assert.equal(slow.ready, true, 'the rewritten record still matches the content digest');
});

// -- LN-15: installing is not rough at the edges

test('install.concurrent: three installs at once leave one whole install, no ENOTEMPTY', async (t) => {
  const dataDir = tmp(t);
  const { pins } = await pinsAt(t);
  const results = await Promise.all(
    [0, 1, 2].map(() => installClaude({ dataDir, fetch: get, platform: 'test-plat', pins })),
  );
  assert.equal(results.filter((r) => !r.already).length, 1, 'exactly one install did the work');
  const ready = await verifyInstalled({ dataDir, pins, platform: 'test-plat' });
  assert.equal(ready.ready, true, 'the install is whole after three concurrent attempts');
});

test('install.clears_staging: a leftover staging folder is removed at the start of an install', async (t) => {
  const dataDir = tmp(t);
  const { pins } = await pinsAt(t);
  const base = join(dataDir, 'runtimes', 'claude');
  mkdirSync(join(base, '.staging-0.9.9-dead'), { recursive: true });
  await installClaude({ dataDir, fetch: get, platform: 'test-plat', pins });
  assert.equal(existsSync(join(base, '.staging-0.9.9-dead')), false, 'the orphan staging folder is gone');
});
