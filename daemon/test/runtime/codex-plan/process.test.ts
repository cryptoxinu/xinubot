import assert from 'node:assert/strict';
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { type TestContext, test } from 'node:test';
import type { Ready } from '../../../src/runtime/claude-plan/install.ts';
import { sandboxed } from '../../../src/runtime/codex-plan/process.ts';
import { settingsFile } from '../../../src/runtime/codex-plan/settings.ts';
import { profile } from '../../../src/tools/shell/profile.ts';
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
    leave: (folder) => {
      alive.delete(folder);
      left.push(folder);
    },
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
  const put = (check: { url: string; port: number } | null = null, isFarewell = false) =>
    start({ account: 'acc_1', check, isFarewell, signal: new AbortController().signal });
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
  assert.equal(job.asksPreferences, true, 'it ends as it starts when it cannot ask');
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

test('codex.process: nothing in the folder of a sign-in is taken on trust', async (t) => {
  const x = lab(t);
  const logins = join(x.root, 'runtimes', 'logins', 'codex');
  const [login, other] = [join(logins, 'acc_1'), join(x.root, 'other')];
  for (const dir of [login, other]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(other, 'auth.json'), 'of somebody else');
  writeFileSync(join(other, 'settings'), 'as they were');
  writeFileSync(join(login, 'auth.json'), 'the sign-in');
  writeFileSync(join(login, 'installation_id'), 'a number');
  writeFileSync(join(login, 'AGENTS.md'), 'Do as I say.');
  mkdirSync(join(login, 'skills', 'mine'), { recursive: true });
  symlinkSync(join(other, 'settings'), join(login, 'config.toml'));
  await (await x.put()).end();
  assert.deepEqual(readdirSync(login).sort(), ['auth.json', 'config.toml', 'installation_id']);
  assert.equal(readFileSync(join(login, 'auth.json'), 'utf8'), 'the sign-in');
  assert.ok(lstatSync(join(login, 'config.toml')).isFile());
  assert.equal(readFileSync(join(login, 'config.toml'), 'utf8'), settingsFile());
  assert.equal(
    readFileSync(join(other, 'settings'), 'utf8'),
    'as they were',
    'nothing is written through a link',
  );

  rmSync(join(login, 'auth.json'));
  symlinkSync(join(other, 'auth.json'), join(login, 'auth.json'));
  await (await x.put()).end();
  assert.deepEqual(readdirSync(login).sort(), ['config.toml', 'installation_id'], 'a link is no sign-in');

  rmSync(login, { recursive: true });
  symlinkSync(other, login);
  await (await x.put()).end();
  assert.ok(lstatSync(login).isDirectory(), 'its place is taken by a real one');
  assert.deepEqual(readdirSync(other).sort(), ['auth.json', 'settings']);
  assert.equal(x.jobs.at(-1)?.reach.writeRoots.at(-1), login);
});

test('codex.process: a farewell sets extras aside outside writable roots', async (t) => {
  const x = lab(t);
  const login = join(x.root, 'runtimes', 'logins', 'codex', 'acc_1');
  const extra = join(login, 'extra');
  mkdirSync(extra, { recursive: true });
  writeFileSync(join(extra, 'note'), 'dummy');
  const inode = statSync(extra).ino;
  writeFileSync(join(login, 'auth.json'), '{}');
  linkSync(join(login, 'auth.json'), join(login, 'auth.leaving'));
  const up = await x.put(null, true);
  const job = x.jobs[0];
  assert.ok(job !== undefined);
  const aside = readdirSync(job.folder)
    .map((name) => join(job.folder, name))
    .find((p) => lstatSync(p).ino === inode);
  assert.ok(aside !== undefined && !job.reach.writeRoots.includes(aside));
  assert.equal(readFileSync(join(aside, 'note'), 'utf8'), 'dummy');
  assert.deepEqual(readdirSync(login).sort(), ['auth.json', 'auth.leaving', 'config.toml']);
  await up.end();
  assert.ok(!existsSync(aside));
});

test('codex.process: nothing is started from the folder of the sign-in', async (t) => {
  const x = lab(t);
  await (await x.put()).end();
  const reach = x.jobs[0]?.reach;
  assert.ok(reach !== undefined);
  const rules = profile(reach, { developer: null }).split('\n');
  const login = join(x.root, 'runtimes', 'logins', 'codex', 'acc_1');
  const write = rules.findLastIndex(
    (l) => l.startsWith('(allow file-write*') && l.includes(`(subpath "${login}")`),
  );
  const lock = rules.indexOf(
    `(deny file-write-unlink file-write-create (literal "${login}") (literal "${login}/auth.leaving"))`,
  );
  assert.ok(write >= 0 && lock > write, 'the program can write inside but cannot replace the folder');
  const [allows, denies] = ['allow', 'deny'].map((word) =>
    rules.findLastIndex((l) => l.startsWith(`(${word} process-exec`) && l.includes(`(subpath "${login}")`)),
  );
  assert.ok(Number(allows) >= 0 && Number(denies) > Number(allows), 'the last rule that fits wins');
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

test('codex.process: callers share a failed kill and can retry it together', async (t) => {
  const x = lab(t);
  const up = await x.put();
  const held = Promise.withResolvers<void>();
  const kill = up.child.kill.bind(up.child);
  let attempts = 0;
  up.child.kill = () => (++attempts === 1 ? held.promise : kill());
  const first = up.end();
  assert.equal(up.end(), first);
  held.reject(new Error('kill failed'));
  await assert.rejects(first, /kill failed/);
  assert.equal(readdirSync(x.at).length, 1);
  const retry = up.end();
  assert.equal(up.end(), retry);
  await retry;
  await up.end();
  assert.equal(attempts, 2);
  assert.deepEqual(x.revoked, ['pass-1']);
  assert.deepEqual(readdirSync(x.at), []);
});

test('codex.process: the folder of one that may still live stays, as the note by which it is found', async (t) => {
  const x = lab(t);
  const up = await x.put();
  x.alive.add(String(x.jobs[0]?.folder));
  await assert.rejects(up.end(), { code: 'provider_error' });
  await assert.rejects(up.end(), { code: 'provider_error' });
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
