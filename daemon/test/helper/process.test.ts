import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { RUNTIME_OPTIONS, checkRuntime } from '../../src/runtime-check.ts';
import { startDaemon } from '../support/daemon-process.ts';
import { freePort } from '../support/program.ts';
import { shownOf } from '../support/shown.ts';
import { codeIs, fake, tempRoot } from '../support/temp-store.ts';

const MAIN = join(import.meta.dirname, '..', '..', 'src', 'main.ts');
const USES_KEY = join(import.meta.dirname, '..', 'support', 'uses-provider-key.ts');
const started = async (t: TestContext) => {
  const d = await startDaemon(t, { data: tempRoot(t) });
  await d.logged('module.ready');
  return d;
};

void test('the started daemon uses the channel, and an orderly end is code 0', async (t) => {
  const d = await started(t);
  assert.deepEqual(
    d.helper.calls.slice(0, 2).map((c) => c.method),
    ['system.health', 'system.secret_get'],
  );
  assert.equal((await d.helper.call('daemon.status', {})).epoch, 1);
  assert.deepEqual(await d.helper.call('daemon.shutdown', {}), { ok: true });
  assert.deepEqual(await d.ended, { code: 0, signal: null });
});

void test('after a Stop the daemon comes back paused, once', async (t) => {
  const data = tempRoot(t);
  const run = async (): Promise<boolean> => {
    const d = await startDaemon(t, { data });
    await d.logged('module.ready');
    const { paused } = await d.helper.call('daemon.status', {});
    await d.helper.call('daemon.shutdown', {});
    await d.ended;
    return paused;
  };
  assert.equal(await run(), false);
  const mark = join(data, 'run', 'start-paused');
  writeFileSync(mark, '', { mode: 0o600 });
  assert.equal(await run(), true);
  assert.equal(existsSync(mark), false);
});

void test('a daemon whose helper is gone ends too', async (t) => {
  const d = await started(t);
  d.helper.exit();
  assert.deepEqual(await d.ended, { code: 1, signal: null });
});

void test('without the channel nothing starts, and the step is named', async (t) => {
  const args = [MAIN, '--data', tempRoot(t), '--port', String(await freePort())];
  const run = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /stopped at the step helper\. only Xinu Host starts this program/);
});

void test('neither the identity key nor a provider key that was used is in a line, argument or environment', async (t) => {
  const key = fake('sk-' + 'ant-api03-', 95);
  const used: string[] = [];
  const server = createServer((request, response) => {
    used.push(request.headers.authorization ?? '');
    response.writeHead(401).end();
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const d = await startDaemon(t, {
    ...{ data: tempRoot(t), main: USES_KEY, env: { TEST_PORT: String(port) } },
    helper: { fixtures: {}, secrets: { 'provider.example': key } },
  });
  await d.logged('probe.done');
  // The daemon really had the key, and really sent it.
  assert.ok(d.helper.calls.some((c) => JSON.stringify(c.params).includes('provider.example')));
  assert.deepEqual(used, [`Bearer ${key}`]);
  assert.equal((await d.logged('probe.failed'))['error'], 'tool_failed');
  const identity = d.helper.secrets.get('daemon.identity') ?? '';
  const shown = shownOf(d.child.pid ?? 0);
  assert.ok(shown('uses-provider-key.ts'), 'the daemon was seen');
  const diagnostics = d.lines().join('\n');
  assert.ok(diagnostics.includes('"commandLine"'), 'there is a report');
  for (const secret of [identity, key]) {
    assert.ok(!shown(secret), 'a secret is in the list of processes');
    assert.ok(!diagnostics.includes(secret), 'a secret is in the log or the report');
  }
});

void test('clean-start: a release refuses options, arguments and an environment that bring code in', () => {
  const right = {
    env: { HOME: '/x', PATH: '/usr/bin' },
    execArgv: RUNTIME_OPTIONS,
    argv: ['node', 'xinud.mjs'],
  };
  assert.doesNotThrow(() => checkRuntime(right));
  const wrong = [
    { ...right, env: { ...right.env, NODE_OPTIONS: '--require=/tmp/x.js' } },
    { ...right, env: { ...right.env, NODE_PATH: '/tmp' } },
    { ...right, env: { ...right.env, DYLD_INSERT_LIBRARIES: '/tmp/x.dylib' } },
    { ...right, execArgv: [...RUNTIME_OPTIONS, '--inspect'] },
    { ...right, execArgv: [] },
  ];
  for (const w of wrong) assert.throws(() => checkRuntime(w), codeIs('policy_blocked'));
});

void test('clean-start: a release takes every start that Xinu Host makes, and no other', () => {
  const path = join(import.meta.dirname, 'start-arguments.json');
  const shared = JSON.parse(readFileSync(path, 'utf8')) as {
    program: string;
    runtime: string[];
    environment: string[];
    cases: { name: string; rescues: boolean; arguments: string[] }[];
    refused: string[][];
  };
  const env = Object.fromEntries(shared.environment.map((name) => [name, '/v']));
  const script = shared.cases[0]?.arguments[shared.runtime.length] ?? '';
  const start = (given: string[]) => () =>
    checkRuntime({ env, execArgv: shared.runtime, argv: [shared.program, script, ...given] });
  assert.equal(shared.cases.filter((c) => c.rescues).length, 3);
  for (const c of shared.cases) {
    const head = [...shared.runtime, script];
    assert.deepEqual(c.arguments.slice(0, head.length), head, c.name);
    assert.doesNotThrow(start(c.arguments.slice(head.length)), c.name);
  }
  assert.ok(shared.refused.length > 10);
  for (const given of shared.refused) assert.throws(start(given), codeIs('policy_blocked'), given.join(' '));
});

void test('clean-start: no child of the daemon has the channel', async (t) => {
  // The runtime marks what it inherited so that no program it starts gets it; this holds that to be so.
  const { spawn } = await import('node:child_process');
  const script = `
    const { spawnSync } = await import('node:child_process');
    const run = spawnSync('/bin/sh', ['-c', 'if { true >&3; } 2>/dev/null; then echo open; else echo closed; fi']);
    process.stdout.write(run.stdout);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: ['ignore', 'pipe', 'inherit', 'pipe'],
  });
  t.after(() => child.kill('SIGKILL'));
  let text = '';
  child.stdout?.on('data', (c: Buffer) => (text += c.toString()));
  await once(child, 'close');
  assert.equal(text.trim(), 'closed');
});
