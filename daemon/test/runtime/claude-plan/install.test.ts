import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  INSTALL_COMMAND,
  type Pins,
  installClaude,
  pinsFor,
  readTarGz,
  verifyInstalled,
  versionDir,
} from '../../../src/runtime/claude-plan/install.ts';
import { fakeRegistry, member as file, sha512, tgz } from '../../support/npm-tarball.ts';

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
