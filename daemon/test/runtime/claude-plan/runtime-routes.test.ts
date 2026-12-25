import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { claudePlanModule } from '../../../src/runtime/claude-plan/module.ts';
import type { Pins } from '../../../src/runtime/claude-plan/install.ts';
import { fakeRegistry, member, sha512, tgz } from '../../support/npm-tarball.ts';
import { wholeDaemon } from '../../support/whole-daemon.ts';

const get = async (url: string): Promise<Uint8Array> => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`registry ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
};

/** Three made-up packages that are just enough for the transport to load from the installed folder: a fake SDK that
 *  exports the names the adapter imports, a `zod` the adapter resolves beside it, and a platform binary. */
async function fakePins(t: TestContext): Promise<Pins> {
  const sdk = tgz([
    member('package.json', '{"name":"@acme/sdk","main":"sdk.mjs","type":"module"}'),
    member(
      'sdk.mjs',
      'export function query(){}; export function tool(){}; export function createSdkMcpServer(){};',
    ),
  ]);
  const zod = tgz([
    member('package.json', '{"name":"zod","main":"index.mjs","type":"module"}'),
    member('index.mjs', 'export const z = { string: () => ({}) };'),
  ]);
  const bin = tgz([member('package.json', '{"name":"@acme/sdk-test-plat"}'), member('binary', 'MZ')]);
  const base = await fakeRegistry(t, { '/sdk.tgz': sdk, '/zod.tgz': zod, '/bin.tgz': bin });
  const v = '1.0.0';
  return {
    runtime: 'claude',
    package: '@acme/sdk',
    version: v,
    programVersion: '2.1.0',
    main: 'sdk.mjs',
    registry: base + '/',
    packages: [
      { name: '@acme/sdk', version: v, tarball: `${base}/sdk.tgz`, integrity: sha512(sdk) },
      { name: 'zod', version: v, tarball: `${base}/zod.tgz`, integrity: sha512(zod) },
      {
        name: '@acme/sdk-test-plat',
        version: v,
        tarball: `${base}/bin.tgz`,
        integrity: sha512(bin),
        platform: 'test-plat',
      },
    ],
  };
}

test('runtime.routes: status names the install command, install lays the runtime down, status then ready', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'xinu-runtime-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const pins = await fakePins(t);
  const { phone } = await wholeDaemon(t, [], {
    swap: (m) =>
      m.name === 'claude-plan'
        ? claudePlanModule({ dataDir, platform: 'test-plat', pins, fetchTarball: get })
        : m,
  });

  const before = await phone.call('GET', '/runtime/status');
  assert.equal(before['ready'], false, 'the runtime is not loaded before it is installed');
  const reason = before['reason'];
  assert.equal(typeof reason, 'string', 'the not-ready status carries a reason');
  assert.match(reason as string, /xinu runtime install claude/, 'the reason names the command');

  // The install answers at once: it reports `started`, not a finished `already` (LN-15).
  const done = await phone.call('POST', '/runtime/install');
  assert.equal(done['runtime'], 'claude');
  assert.equal(done['version'], '1.0.0');
  assert.equal(done['already'], false);
  assert.equal(done['started'], true);

  // The owner follows it through `status`, which flips to ready once the background install has swapped the tree in.
  let after: JsonObject = {};
  for (let i = 0; i < 500 && after['ready'] !== true; i++) {
    after = await phone.call('GET', '/runtime/status');
    if (after['error'] !== null) assert.fail(`the install failed: ${JSON.stringify(after['error'])}`);
    if (after['ready'] !== true) await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(after['ready'], true, 'the lane loaded the runtime from its folder');
  assert.equal(after['reason'], null);
  assert.equal(after['installing'], null, 'the progress line is cleared once the install is done');

  const again = await phone.call('POST', '/runtime/install');
  assert.equal(again['already'], true, 'installing again does nothing');
  assert.equal(again['started'], false);

  // LN-3: the login route is keyed by the account, so its settings folder is the very one the runtime opens the child
  // against — `loginDir(account)`, not the provider slug — and it names the installed program's full path.
  const login = await phone.call('POST', '/runtime/login/acct-7');
  assert.equal(login['runtime'], 'claude');
  assert.equal(login['account'], 'acct-7', 'the account is echoed back');
  const program = login['program'];
  assert.equal(typeof program, 'string', 'the installed program path is named');
  assert.ok((program as string).endsWith('sdk.mjs'), 'it is the installed entry file');
  const step = login['step'] as string;
  assert.match(step, /logins\/acct-7/, 'the sign-in folder is keyed by the account, not the provider slug');
  assert.ok(!/logins\/anthropic/.test(step), 'it is not the provider-slug folder');
  assert.match(
    step,
    new RegExp((program as string).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    'the step names the program path',
  );
});

test('runtime.login_before_install: the login route works before an install and says to install first', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'xinu-runtime-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const pins = await fakePins(t);
  const { phone } = await wholeDaemon(t, [], {
    swap: (m) =>
      m.name === 'claude-plan'
        ? claudePlanModule({ dataDir, platform: 'test-plat', pins, fetchTarball: get })
        : m,
  });
  const login = await phone.call('POST', '/runtime/login/acct-7');
  assert.equal(login['account'], 'acct-7');
  assert.equal(login['program'], null, 'nothing is installed yet, so there is no program path');
  assert.match(login['step'] as string, /install claude/, 'it points the owner at the install first');
});
