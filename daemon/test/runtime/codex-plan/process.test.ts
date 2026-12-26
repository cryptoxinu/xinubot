import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { type TestContext, test } from 'node:test';
import type { Ready } from '../../../src/runtime/claude-plan/install.ts';
import { sandboxed } from '../../../src/runtime/codex-plan/process.ts';
import { settingsFile } from '../../../src/runtime/codex-plan/settings.ts';
import type { Job, JobResult, SandboxRunner } from '../../../src/tools/shell/runner.ts';
import type { EgressProxy, EgressRequest } from '../../../src/web/egress/proxy.ts';
import { tempStore } from '../../support/temp-store.ts';

const USED = { memoryBytes: 0, cpuMs: 0 };

function lab(t: TestContext, o: { holds?: boolean; ready?: Ready; fails?: boolean } = {}) {
  const s = tempStore(t);
  const { root } = s.dir;
  const dir = join(root, 'runtimes', 'codex', '1');
  const program = join(dir, 'bin', 'codex');
  mkdirSync(dirname(program), { recursive: true });
  writeFileSync(program, '');
  const jobs: Job[] = [];
  const exit = Promise.withResolvers<JobResult>();
  const seen: { command: string; mode: number }[] = [];
  const alive = new Set<string>();
  const left: string[] = [];
  const sandbox: SandboxRunner = {
    available: () => Promise.resolve(o.holds !== false),
    run: () => Promise.reject(new Error('it stays')),
    isAlive: (folder) => alive.has(folder),
    leave: (folder) => void left.push(folder),
    serve: (job) => {
      if (o.fails === true) return Promise.reject(new Error('no such luck'));
      jobs.push(job);
      seen.push({
        command: readFileSync(job.commandFile, 'utf8'),
        mode: statSync(job.commandFile).mode & 0o777,
      });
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
  const start = sandboxed({
    ...{ log: s.log, data: root, jobs: at, sandbox: () => sandbox, proxy: () => proxy },
    sandboxReady: () => Promise.resolve(),
    installed: () => Promise.resolve(o.ready ?? { ready: true, version: '1', dir, entry: '' }),
    programIn: (d) => join(d, 'bin', 'codex'),
    loginDir: (account) => join(root, 'runtimes', 'logins', 'codex', account),
  });
  const put = (check: { url: string; port: number } | null = null) =>
    start({ account: 'acc_1', check, signal: new AbortController().signal });
  return {
    root: realpathSync(root),
    at,
    jobs,
    seen,
    asked,
    revoked,
    alive,
    left,
    exit,
    program: realpathSync(program),
    put,
  };
}

test('codex.process: it reaches two hosts, its own two folders and one port, and nothing else', async (t) => {
  const x = lab(t);
  const up = await x.put({ url: 'http://127.0.0.1:81/k/v1', port: 81 });
  const [job] = x.jobs;
  assert.ok(job !== undefined);
  assert.deepEqual(x.asked, [{ client: 'runtime', allowedHosts: ['chatgpt.com', 'auth.openai.com'] }]);
  const login = join(x.root, 'runtimes', 'logins', 'codex', 'acc_1');
  const made = job.folder;
  assert.deepEqual(job.reach.writeRoots, [
    join(made, 'home'),
    join(made, 'work'),
    join(made, 'state'),
    login,
  ]);
  assert.deepEqual(job.reach.startRoots, [dirname(x.program)]);
  assert.equal(job.reach.owner?.data, x.root, 'the data of the daemon is closed to it');
  assert.deepEqual(job.ports, [81]);
  assert.equal(up.cwd, join(made, 'work'));
  assert.equal(readFileSync(join(login, 'config.toml'), 'utf8'), settingsFile());
  assert.equal(statSync(login).mode & 0o777, 0o700);
  assert.match(x.seen[0]?.command ?? '', /^exec '.*\/bin\/codex' 'app-server' '--strict-config'/);
  assert.equal(x.seen[0]?.mode, 0o400);
  assert.ok(!JSON.stringify(job.env).includes('KEY'));

  await up.end();
  assert.deepEqual(x.revoked, ['pass-1']);
  assert.deepEqual(readdirSync(x.at), [], 'what it wrote for this start is gone');
  assert.ok(existsSync(login), 'its sign-in stays');
});

test('codex.process: one that goes by itself, or never comes up, leaves nothing', async (t) => {
  const x = lab(t);
  await x.put();
  assert.deepEqual(x.jobs[0]?.ports, []);
  x.exit.resolve({ status: 'exited', output: '', durationMs: 0, used: USED });
  for (let n = 0; n < 200 && readdirSync(x.at).length > 0; n++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual([readdirSync(x.at), x.revoked], [[], ['pass-1']]);
  const y = lab(t, { fails: true });
  await assert.rejects(y.put(), /no such luck/);
  assert.deepEqual([readdirSync(y.at), y.revoked], [[], ['pass-1']]);
});

test('codex.process: the folder of one that may still live stays, as the note by which it is found', async (t) => {
  const x = lab(t);
  const up = await x.put();
  x.alive.add(String(x.jobs[0]?.folder));
  await up.end();
  assert.equal(readdirSync(x.at).length, 1);
  assert.deepEqual(x.left, [x.jobs[0]?.folder], 'the sandbox is told, or it would run nothing any more');
});

test('codex.process: without a sandbox that holds, or with a changed file, nothing starts', async (t) => {
  const x = lab(t, { holds: false });
  await assert.rejects(x.put(), /no sandbox/);
  const y = lab(t, { ready: { ready: false, version: '1', reason: 'a file changed' } });
  await assert.rejects(y.put(), /a file changed/);
  assert.deepEqual([x.jobs, y.jobs, x.asked, y.asked], [[], [], [], []]);
});
