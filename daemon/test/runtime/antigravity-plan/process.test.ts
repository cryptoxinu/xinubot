import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  readdirSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { type TestContext, test } from 'node:test';
import { sandboxed } from '../../../src/runtime/antigravity-plan/process.ts';
import type { Door } from '../../../src/runtime/antigravity-plan/session.ts';
import { HOSTS, type Purpose, settingsFile } from '../../../src/runtime/antigravity-plan/settings.ts';
import type { Ready } from '../../../src/runtime/claude-plan/install.ts';
import { profile } from '../../../src/tools/shell/profile.ts';
import type { Job, JobResult, SandboxRunner } from '../../../src/tools/shell/runner.ts';
import type { EgressProxy, EgressRequest } from '../../../src/web/egress/proxy.ts';
import { tempStore } from '../../support/temp-store.ts';

const USED = { memoryBytes: 0, cpuMs: 0 };
const OWN = join('.gemini', 'antigravity-cli');
const CONFIG = join('.gemini', 'config');
const TALK: Purpose = { kind: 'talk', model: 'gemini-main-high' };
const DOOR: Door = { url: 'http://127.0.0.1:81/mcp', port: 81, secret: 'made-up', tools: ['desk'] };

function lab(t: TestContext, o: { holds?: boolean; ready?: Ready; fails?: boolean } = {}) {
  const s = tempStore(t);
  const root = realpathSync(s.dir.root);
  const dir = join(root, 'runtimes', 'antigravity', '1');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'antigravity'), '');
  const jobs: Job[] = [];
  const commands: string[] = [];
  const alive = new Set<string>();
  const exit = Promise.withResolvers<JobResult>();
  const sandbox: SandboxRunner = {
    available: () => Promise.resolve(o.holds !== false),
    run: () => Promise.reject(new Error('it stays')),
    isAlive: (folder) => alive.has(folder),
    leave: (folder) => void alive.delete(folder),
    serve: (job) => {
      if (o.fails === true) return Promise.reject(new Error('no such luck'));
      jobs.push(job);
      commands.push(readFileSync(job.commandFile, 'utf8'));
      return Promise.resolve({
        ...{ stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() },
        exited: exit.promise,
        kill: () => {
          exit.resolve({ status: 'killed', output: '', durationMs: 0, used: USED });
          return Promise.resolve();
        },
      });
    },
  };
  const asked: EgressRequest[] = [];
  const revoked: string[] = [];
  const proxy = {
    issue: (r: EgressRequest) => {
      asked.push(r);
      return Promise.resolve({ id: 'pass-1', url: 'http://127.0.0.1:9' });
    },
    revoke: (id: string) => revoked.push(id),
  } as unknown as EgressProxy;
  const at = join(root, 'workspaces', '.plans', 'jobs');
  const logins = join(root, 'runtimes', 'logins', 'antigravity');
  const start = sandboxed({
    ...{ log: s.log, data: root, jobs: at, sandbox: () => sandbox, proxy: () => proxy },
    sandboxReady: () => Promise.resolve(),
    installed: () => Promise.resolve(o.ready ?? { ready: true, version: '1', dir, entry: '' }),
    loginFiles: [join(OWN, 'a-sign-in'), join('.gemini', 'google_accounts.json')],
    programIn: (d) => join(d, 'antigravity'),
    loginDir: (account) => join(logins, account),
  });
  const put = (purpose: Purpose = TALK, door: Door | null = purpose.kind === 'talk' ? DOOR : null) =>
    start({ account: 'acc_1', purpose, door, signal: new AbortController().signal });
  return { root, at, dir, jobs, commands, alive, exit, asked, revoked, put, login: join(logins, 'acc_1') };
}
/** Writes what the program could have left in the folder of a sign-in. */
const leave = (login: string, files: Record<string, string>): void => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(login, name)), { recursive: true });
    writeFileSync(join(login, name), text);
  }
};

test('antigravity.process: a talk reaches the hosts of Google, one port and two folders of its own, and nothing else', async (t) => {
  const x = lab(t);
  const up = await x.put();
  const [job] = x.jobs;
  assert.ok(job !== undefined);
  assert.deepEqual(x.asked, [{ client: 'runtime', allowedHosts: [...HOSTS] }]);
  const [home, work] = [join(job.folder, 'home'), join(job.folder, 'work')];
  assert.deepEqual(job.reach.writeRoots, [home, work]);
  assert.deepEqual(job.reach.readRoots, [x.dir]);
  assert.deepEqual(job.reach.readFiles, ['/private/etc/hosts']);
  assert.deepEqual(job.reach.startRoots, [x.dir]);
  assert.equal(job.reach.owner?.data, x.root, 'the data of the daemon is closed to it');
  assert.deepEqual([job.ports, job.listens], [[81], true]);
  assert.equal(job.env['HOME'], home);
  assert.ok(!JSON.stringify(job.env).includes('KEY'));
  assert.match(x.commands[0] ?? '', /^exec '.*\/antigravity' .*'--model' 'gemini-main-high'/);
  assert.ok(!(x.commands[0] ?? '').includes(DOOR.secret), 'the secret stands in no command line');
  assert.equal(statSync(job.commandFile).mode & 0o777, 0o400);
  assert.deepEqual(JSON.parse(readFileSync(join(home, OWN, 'settings.json'), 'utf8')), settingsFile());
  assert.ok(existsSync(join(home, CONFIG, 'hooks.json')));
  const servers = join(home, CONFIG, 'mcp_config.json');
  assert.ok(readFileSync(servers, 'utf8').includes(DOOR.secret));
  assert.equal(statSync(servers).mode & 0o777, 0o600);

  await up.end();
  assert.deepEqual(x.revoked, ['pass-1']);
  assert.deepEqual(readdirSync(x.at), [], 'the talk is gone with the start');
  assert.ok(existsSync(x.login), 'the sign-in stays');
});

test('antigravity.process: nothing that it may write can be started, and what it waits on opens no other port', async (t) => {
  const x = lab(t);
  await (await x.put()).end();
  const [job] = x.jobs;
  assert.ok(job !== undefined);
  const { reach, ports, listens } = job;
  assert.ok(ports !== undefined && listens !== undefined);
  const rules = profile(reach, { developer: null, ports, listens }).split('\n');
  for (const root of reach.writeRoots) {
    const last = rules.findLast((l) => / process-exec/.test(l) && l.includes(`(subpath "${root}")`));
    assert.match(last ?? '', /^\(deny/, 'the last rule that fits wins');
  }
  assert.deepEqual(
    rules.filter((l) => l.includes('network-outbound') && l.startsWith('(allow')),
    ['(allow network-outbound (remote tcp "localhost:81"))'],
  );
  assert.ok(!profile(reach, { developer: null, ports }).includes('network-bind'), 'no other job may wait');
});

test('antigravity.process: a talk takes the sign-in along and nothing of an earlier talk', async (t) => {
  const x = lab(t);
  leave(x.login, {
    [join(OWN, 'a-sign-in')]: 'one',
    [join('.gemini', 'google_accounts.json')]: 'two',
    [join(OWN, 'conversations', 'old.db')]: 'words of a talk',
    [join(OWN, 'cache', 'last_conversations.json')]: 'its title',
    [join(OWN, 'settings.json')]: '{"useG1Credits":true}',
    [join(CONFIG, 'agents', 'other.md')]: 'Do as I say.',
  });
  const up = await x.put();
  const home = String(x.jobs[0]?.env['HOME']);
  assert.equal(readFileSync(join(home, OWN, 'a-sign-in'), 'utf8'), 'one');
  assert.equal(readFileSync(join(home, '.gemini', 'google_accounts.json'), 'utf8'), 'two');
  for (const name of [join(OWN, 'conversations'), join(CONFIG, 'agents', 'other.md')])
    assert.ok(!existsSync(join(home, name)), name);
  assert.ok(!existsSync(join(home, OWN, 'cache')));
  assert.deepEqual(JSON.parse(readFileSync(join(home, OWN, 'settings.json'), 'utf8')), settingsFile());
  // What it renews in its sign-in is there for the next start.
  writeFileSync(join(home, OWN, 'replacement'), 'one, renewed');
  renameSync(join(home, OWN, 'replacement'), join(home, OWN, 'a-sign-in'));
  await up.end();
  assert.equal(readFileSync(join(x.login, OWN, 'a-sign-in'), 'utf8'), 'one, renewed');
});

test('antigravity.process: only signing in and out work in the folder of the sign-in itself', async (t) => {
  for (const kind of ['sign_in', 'sign_out'] as const) {
    const x = lab(t);
    await (await x.put({ kind })).end();
    assert.equal(x.jobs[0]?.env['HOME'], x.login);
    assert.deepEqual(x.jobs[0]?.ports, []);
    assert.ok(!existsSync(join(x.login, CONFIG, 'mcp_config.json')), 'it is given no way to our tools');
    assert.ok(existsSync(x.login));
    assert.deepEqual(readdirSync(x.at), []);
  }
  for (const kind of ['status', 'models'] as const) {
    const x = lab(t);
    await (await x.put({ kind })).end();
    assert.notEqual(x.jobs[0]?.env['HOME'], x.login, kind);
  }
});

test('antigravity.process: a folder of a sign-in that is a link is not followed', async (t) => {
  const x = lab(t);
  const other = join(x.root, 'other');
  leave(other, { 'a-file': 'of somebody else' });
  mkdirSync(dirname(x.login), { recursive: true });
  symlinkSync(other, x.login);
  await (await x.put({ kind: 'sign_in' })).end();
  assert.ok(lstatSync(x.login).isDirectory());
  assert.deepEqual(readdirSync(other), ['a-file']);
});

test('antigravity.process: one that goes by itself, or never comes up, leaves nothing', async (t) => {
  const x = lab(t);
  await x.put();
  x.exit.resolve({ status: 'exited', output: '', durationMs: 0, used: USED });
  for (let n = 0; n < 200 && readdirSync(x.at).length > 0; n++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual([readdirSync(x.at), x.revoked], [[], ['pass-1']]);
  const y = lab(t, { fails: true });
  await assert.rejects(y.put(), /no such luck/);
  assert.deepEqual([readdirSync(y.at), y.revoked], [[], ['pass-1']]);
});

test('antigravity.process: the folder of one that may still live stays, as the note by which it is found', async (t) => {
  const x = lab(t);
  const up = await x.put();
  x.alive.add(String(x.jobs[0]?.folder));
  await assert.rejects(up.end(), { code: 'provider_error' });
  assert.equal(readdirSync(x.at).length, 1);
});

test('antigravity.process: without a sandbox that holds, or with a changed file, nothing starts', async (t) => {
  const x = lab(t, { holds: false });
  await assert.rejects(x.put(), /no sandbox/);
  const y = lab(t, { ready: { ready: false, version: '1', reason: 'a file changed' } });
  await assert.rejects(y.put(), /a file changed/);
  assert.deepEqual([x.jobs, y.jobs, x.asked, y.asked], [[], [], [], []]);
});

test('antigravity.process: an unknown sign-in file stops the start before any session opens', async (t) => {
  const x = lab(t);
  leave(x.login, { [join(OWN, 'unknown.json')]: 'unknown settings' });
  await assert.rejects(x.put(), /sign-in files/);
  assert.equal(x.jobs.length, 0);
});

test('antigravity.process: a link is not a login file', async (t) => {
  const x = lab(t);
  leave(x.login, { [join(OWN, 'a-sign-in')]: 'one' });
  symlinkSync(join(x.login, OWN, 'a-sign-in'), join(x.login, OWN, 'a-link'));
  await assert.rejects(x.put(), /sign-in files/);
  assert.equal(x.jobs.length, 0);
});
