import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const PROGRAM = fileURLToPath(new URL('../../deploy.mjs', import.meta.url));
const [KEY, SECOND] = ['ab'.repeat(32), 'cd'.repeat(32)];

/** Plays the command line of Railway. It writes down each call, and holds what `status` says in a file. */
const RAILWAY = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
const at = process.env.STAGE, args = process.argv.slice(2);
appendFileSync(at + '/calls', JSON.stringify(args) + '\\n');
const has = existsSync(at + '/deploy') ? JSON.parse(readFileSync(at + '/deploy', 'utf8')) : {};
const edges = (nodes) => ({ edges: nodes.map((node) => ({ node })) });
if (args[0] === process.env.FAILS) process.exit(1);
const projects = JSON.parse(readFileSync(at + '/projects', 'utf8'));
if (args[0] === 'list') console.log(JSON.stringify(projects));
if (args[0] === 'init') {
  writeFileSync(at + '/projects', JSON.stringify([...projects, {id: 'p1', name: 'xinu-relay'}]));
  writeFileSync(at + '/empty', '');
}
if (args[0] === 'link' && process.env.SHAPE === 'empty' && args.includes('--service')) process.exit(1);
if (args[0] === 'add') writeFileSync(at + '/added', '');
if (args[0] === 'domain') console.log('{"domain":"https://relay-x.up.railway.app"}');
if (args[0] === 'environment')
  writeFileSync(at + '/deploy', JSON.stringify(JSON.parse(readFileSync(0, 'utf8')).services.s1.deploy));
if (args[0] === 'status') {
  const shape = process.env.SHAPE;
  const empty = (shape === 'empty' || existsSync(at + '/empty')) && !existsSync(at + '/added');
  const services = empty ? [] : [{id: 's1', name: 'relay'}];
  if (shape === 'extra') services.push({id: 's2', name: 'web'});
  const instance = {serviceId: shape === 'wrong-service' ? 's2' : 's1',
    environmentId: shape === 'wrong-environment' ? 'e2' : 'e1',
    latestDeployment: { status: 'SUCCESS', meta: { serviceManifest: { deploy: has } } }};
  const places = [{id:'e1', name:'production', serviceInstances: edges(empty ? [] : [instance])}];
  if (shape === 'two') places.push({id:'e2', name:'staging'});
  console.log(JSON.stringify({id: shape === 'wrong-project' ? 'p2' : 'p1', name: 'xinu-relay',
    services: edges(services), environments: edges(places)}));
}
`;
/** Stands for the net: the relay answers, or does not. */
const NET = `globalThis.fetch = async (url) => {
  if (String(url) !== 'https://relay-x.up.railway.app/healthz') throw new Error('another address');
  return { status: Number(process.env.HEALTH) };
};`;

async function deploy(t: TestContext, projects: object[], args: string[], more: Record<string, string> = {}) {
  const stage = mkdtempSync(join(tmpdir(), 'relay-deploy-'));
  t.after(() => rmSync(stage, { recursive: true, force: true }));
  writeFileSync(join(stage, 'projects'), JSON.stringify(projects));
  writeFileSync(join(stage, 'railway.mjs'), RAILWAY);
  writeFileSync(join(stage, 'net.mjs'), NET);
  writeFileSync(join(stage, 'calls'), '');
  writeFileSync(
    join(stage, 'railway'),
    `#!/bin/sh\nexec "${process.execPath}" "${stage}/railway.mjs" "$@"\n`,
  );
  chmodSync(join(stage, 'railway'), 0o755);
  const env = { ...process.env, STAGE: stage, PATH: `${stage}:${process.env['PATH'] ?? ''}`, HEALTH: '200' };
  const run = spawn(process.execPath, ['--import', join(stage, 'net.mjs'), PROGRAM, ...args], {
    env: { ...env, RELAY_DEPLOY_PAUSE: '1', ...more },
  });
  let said = '';
  for (const stream of [run.stdout, run.stderr]) stream.on('data', (d: Buffer) => (said += d.toString()));
  const code = await new Promise<number | null>((done) => run.on('close', done));
  const calls = readFileSync(join(stage, 'calls'), 'utf8').split('\n').filter(Boolean);
  return { code, said, calls: calls.map((c) => JSON.parse(c) as string[]) };
}
const names = (calls: string[][]): string => calls.map((c) => c[0]).join(' ');

test('relay.deploy: the first one makes the project, and the limits stand before anything runs', async (t) => {
  const { code, said, calls } = await deploy(t, [{ id: 'p0', name: 'another' }], [KEY]);
  assert.equal(code, 0, said);
  assert.match(said, /https:\/\/relay-x\.up\.railway\.app\//);
  assert.ok(names(calls).startsWith('list init'));
  assert.ok(names(calls).includes('environment status domain up status'));
  assert.ok(calls.find(([name]) => name === 'add')?.includes(`HOST_KEYS=${KEY}`));
});

test('relay.deploy: another list of keys goes into the project that is there, and into no other', async (t) => {
  const there = [
    { id: 'p0', name: 'another' },
    { id: 'p1', name: 'xinu-relay' },
  ];
  const { code, said, calls } = await deploy(t, there, [`${KEY}, ${SECOND.toUpperCase()}`]);
  assert.equal(code, 0, said);
  assert.deepEqual(calls[1]?.slice(0, 3), ['link', '--project', 'p1']);
  assert.ok(calls.find(([name]) => name === 'variable')?.includes(`HOST_KEYS=${KEY},${SECOND}`));
  assert.ok(!names(calls).includes('init'));
  const again = await deploy(t, there, []);
  assert.equal(again.code, 0, again.said);
  assert.ok(!names(again.calls).includes('variable'), 'without keys the list stays');
});

test('relay.deploy: nothing is made on a guess, and a relay that does not answer is no success', async (t) => {
  const none = await deploy(t, [], [KEY], { FAILS: 'list' });
  assert.deepEqual([none.code, names(none.calls)], [1, 'list']);
  for (const args of [['not-a-key'], [KEY, SECOND], [`${KEY},`]]) {
    const wrong = await deploy(t, [], args);
    assert.deepEqual([wrong.code, wrong.calls], [1, []], args.join(' '));
  }
  assert.equal(names((await deploy(t, [], [])).calls), 'list');
  const silent = await deploy(t, [], [KEY], { HEALTH: '502' });
  assert.equal(silent.code, 1);
  assert.match(silent.said, /does not answer/);
});

test('relay.deploy: an unexpected target receives no writes', async (t) => {
  for (const SHAPE of ['wrong-project', 'wrong-service', 'wrong-environment', 'two', 'extra']) {
    const result = await deploy(t, [{ id: 'p1', name: 'xinu-relay' }], [KEY], { SHAPE });
    assert.deepEqual(
      result.calls.filter(([name]) => !['list', 'link', 'status'].includes(name ?? '')),
      [],
      SHAPE,
    );
    assert.equal(result.code, 1, SHAPE);
  }
});

test('relay.deploy: a break after init resumes at the missing service', async (t) => {
  const result = await deploy(t, [{ id: 'p1', name: 'xinu-relay' }], [KEY], { SHAPE: 'empty' });
  assert.equal(result.code, 0, result.said);
  assert.equal(result.calls.filter(([name]) => name === 'add').length, 1);
  assert.ok(!names(result.calls).includes('init'));
  assert.ok(result.calls.find(([name]) => name === 'add')?.includes(`HOST_KEYS=${KEY}`));
});
