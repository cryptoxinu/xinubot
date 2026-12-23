import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { RUNTIME_OPTIONS, checkRuntime } from '../../src/runtime-check.ts';
import { startDaemon } from '../support/daemon-process.ts';
import { codeIs, fake, tempRoot } from '../support/temp-store.ts';

const MAIN = join(import.meta.dirname, '..', '..', 'src', 'main.ts');
const started = async (t: TestContext, secrets: Record<string, string> = {}) => {
  const d = startDaemon(t, { data: tempRoot(t), helper: { fixtures: {}, secrets } });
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
    const d = startDaemon(t, { data });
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

void test('without the channel nothing starts, and the step is named', (t) => {
  const run = spawnSync(process.execPath, [MAIN, '--data', tempRoot(t)], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /stopped at the step helper\. only Xinu Host starts this program/);
});

void test('the identity key is in no line, argument or environment of the daemon', async (t) => {
  const canary = fake('canary-', 40);
  const d = await started(t, { 'provider.example': canary });
  const identity = d.helper.secrets.get('daemon.identity') ?? '';
  const seen = spawnSync('/bin/ps', ['-Eww', '-o', 'command=', '-p', String(d.child.pid)], {
    encoding: 'utf8',
  });
  assert.ok(process.platform !== 'darwin' || seen.stdout.includes('main.ts'));
  for (const text of [seen.stdout, d.lines().join('\n')]) {
    assert.ok(!text.includes(identity) && !text.includes(canary));
  }
});

void test('clean-start: a release refuses options, arguments and an environment that bring code in', () => {
  const right = {
    env: { HOME: '/x', PATH: '/usr/bin' },
    execArgv: RUNTIME_OPTIONS,
    argv: ['node', 'xinud.mjs'],
  };
  assert.doesNotThrow(() => checkRuntime(right));
  const address = ['--port', '47615', '--name', 'mac.example.net'];
  assert.doesNotThrow(() => checkRuntime({ ...right, argv: [...right.argv, ...address] }));
  const wrong = [
    { ...right, env: { ...right.env, NODE_OPTIONS: '--require=/tmp/x.js' } },
    { ...right, env: { ...right.env, NODE_PATH: '/tmp' } },
    { ...right, env: { ...right.env, DYLD_INSERT_LIBRARIES: '/tmp/x.dylib' } },
    { ...right, execArgv: [...RUNTIME_OPTIONS, '--inspect'] },
    { ...right, execArgv: [] },
    { ...right, argv: [...right.argv, '--data=/tmp'] },
    { ...right, argv: [...right.argv, '--data', '/tmp'] },
    { ...right, argv: [...right.argv, '--port'] },
  ];
  for (const w of wrong) assert.throws(() => checkRuntime(w), codeIs('policy_blocked'));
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
