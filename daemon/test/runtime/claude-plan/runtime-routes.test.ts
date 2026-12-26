import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { planDoors } from '../../../src/models/plan-door.ts';
import { claudePlanModule } from '../../../src/runtime/claude-plan/module.ts';
import type { Pins } from '../../../src/runtime/claude-plan/install.ts';
import { fakeRegistry, member, sha512, tgz } from '../../support/npm-tarball.ts';
import { type WholeDaemon, wholeDaemon } from '../../support/whole-daemon.ts';

/** Add a plan sign-in so the login lane serves it: an account with `provider.kind === 'plan_login'` (LN-3, point 5). */
function addPlanAccount(d: WholeDaemon, id: string): void {
  d.store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, 'personal', 'provider', 'Claude', 'ok', 0, 1, 1, 1, ?, 0)`,
      )
      .run([id, JSON.stringify({ provider: { slug: 'anthropic', kind: 'plan_login', runtime: 'claude' } })]),
  );
}

/** What one shell word splits to when the shell parses it — a path with a space must come back whole, not cut. */
function splitsToOneArg(word: string): string {
  return execFileSync('sh', ['-c', `set -- ${word}; printf %s "$1"`], { encoding: 'utf8' });
}
/** The value of a `KEY=<word>` setting in the step text, single-quoted word and all (as the owner would paste it). */
function settingWord(step: string, key: string): string {
  const m = new RegExp(`${key}=('(?:[^']|'\\\\'')*'|\\S+)`).exec(step);
  if (m?.[1] === undefined) throw new Error(`no ${key}= in: ${step}`);
  return m[1];
}

/** A plan sign-in's account id (the login route is keyed by it), and a non-plan one, both of the required `acc_` shape. */
const PLAN_ACCT = 'acc_00000000000000000000000007';
const ENDPOINT_ACCT = 'acc_00000000000000000000000008';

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
  // The platform binary package carries the vendor's own `claude` program — the file the owner runs `/login` with.
  const bin = tgz([
    member('package.json', '{"name":"@acme/sdk-test-plat"}'),
    member('claude', '#!/bin/sh\nexit 0\n'),
  ]);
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
  // A data folder with a SPACE in it, like the shipped "Application Support" path: the login step must quote it (LN-3).
  const dataDir = mkdtempSync(join(tmpdir(), 'xinu runtime '));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const pins = await fakePins(t);
  const d = await wholeDaemon(t, [], {
    swap: (m) =>
      m.name === 'claude-plan'
        ? claudePlanModule({ dataDir, platform: 'test-plat', pins, fetchTarball: get })
        : m,
  });
  const { phone } = d;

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
  // against — `loginDir(account)`, not the provider slug — and it names the vendor's own `claude` PROGRAM (the platform
  // binary), not the library we import (`sdk.mjs`). It serves a plan sign-in only, and quotes both paths for a shell.
  addPlanAccount(d, PLAN_ACCT);
  const login = await phone.call('POST', `/runtime/login/${PLAN_ACCT}`);
  assert.equal(login['runtime'], 'claude');
  assert.equal(login['account'], PLAN_ACCT, 'the account is echoed back');
  assert.equal(
    planDoors.get('claude')?.signIn(PLAN_ACCT).step,
    'waiting',
    'the page of the sign-ins shows it',
  );
  const program = login['program'] as string;
  assert.equal(typeof program, 'string', 'the installed program path is named');
  assert.ok(program.endsWith('/claude'), `it is the vendor program \`claude\`, not the library: ${program}`);
  assert.ok(!program.endsWith('sdk.mjs'), 'it is NOT the library entry file');
  const step = login['step'] as string;
  assert.match(
    step,
    new RegExp(`logins/${PLAN_ACCT}`),
    'the sign-in folder is keyed by the account, not the slug',
  );
  assert.ok(!/logins\/anthropic/.test(step), 'it is not the provider-slug folder');

  // The step is a real shell instruction: each quoted path — a folder with a space in it — parses with `sh -n` and
  // splits back to exactly one argument, not cut at the space (LN-3).
  const configWord = settingWord(step, 'CLAUDE_CONFIG_DIR');
  assert.ok(configWord.startsWith("'"), `the config dir is single-quoted: ${configWord}`);
  assert.ok(
    join(dataDir, 'claude').includes(' '),
    'the data folder really has a space, so the quoting is tested',
  );
  execFileSync('sh', ['-n', '-c', `: ${configWord}`]); // parses as one shell word
  assert.equal(
    splitsToOneArg(configWord),
    join(dataDir, 'claude', 'logins', PLAN_ACCT),
    'the config dir splits to the one folder, not cut at its space',
  );
  const programWord = /program at ('(?:[^']|'\\'')*'|\S+) with CLAUDE_CONFIG_DIR/.exec(step)?.[1];
  assert.ok(programWord !== undefined, `the step names the program path: ${step}`);
  assert.equal(
    splitsToOneArg(programWord),
    program,
    'the program path splits to one argument, not cut at a space',
  );
});

// LN-3: the login lane serves a plan sign-in only, and never lets an account name point outside the login root.
test('runtime.login_refuses: a non-plan account and a traversal name are both refused', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'xinu-runtime-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const pins = await fakePins(t);
  const d = await wholeDaemon(t, [], {
    swap: (m) =>
      m.name === 'claude-plan'
        ? claudePlanModule({ dataDir, platform: 'test-plat', pins, fetchTarball: get })
        : m,
  });

  // An account that exists but is not a plan sign-in is refused.
  d.store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, 'personal', 'provider', 'Key', 'ok', 0, 1, 1, 1, ?, 0)`,
      )
      .run([ENDPOINT_ACCT, JSON.stringify({ provider: { slug: 'anthropic', kind: 'endpoint' } })]),
  );
  await assert.rejects(
    () => d.phone.call('POST', `/runtime/login/${ENDPOINT_ACCT}`),
    /not a plan sign-in|invalid/i,
  );

  // A `..` in the name — which would point the login folder at the parent of the login root — is refused outright.
  await assert.rejects(() => d.phone.call('POST', '/runtime/login/..'), /plain account name|invalid/i);
});

test('runtime.login_before_install: the login route works before an install and says to install first', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'xinu-runtime-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const pins = await fakePins(t);
  const d = await wholeDaemon(t, [], {
    swap: (m) =>
      m.name === 'claude-plan'
        ? claudePlanModule({ dataDir, platform: 'test-plat', pins, fetchTarball: get })
        : m,
  });
  addPlanAccount(d, PLAN_ACCT);
  const login = await d.phone.call('POST', `/runtime/login/${PLAN_ACCT}`);
  assert.equal(login['account'], PLAN_ACCT);
  assert.equal(login['program'], null, 'nothing is installed yet, so there is no program path');
  assert.match(login['step'] as string, /install claude/, 'it points the owner at the install first');
});
