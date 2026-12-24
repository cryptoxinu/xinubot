import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import { endExactly, processes } from '../../src/tools/shell/processes.ts';
import { endLeftovers } from '../../src/tools/shell/runner.ts';
import { ON_MAC, sandboxLab } from '../support/sandbox-lab.ts';

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const pidsIn = (path: string): number[] =>
  existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map(Number) : [];

/** Forks twice, leaves its group as far as the system lets it, forgets where it came from and holds no file. */
const HIDE = `
import os, sys, time
note = os.open("pids", os.O_WRONLY | os.O_APPEND | os.O_CREAT)
def gone():
    if os.fork(): os._exit(0)
for step in ("setsid", "setpgrp"):
    try: getattr(os, step)()
    except OSError: pass
if os.fork() == 0:
    gone()
    os.write(note, b"%d\\n" % os.getpid())
    os.chdir("/")
    for fd in range(0, 64):
        try: os.close(fd)
        except OSError: pass
    time.sleep(60)
# The kernel starts this one in a group of its own, which no refused call of the job is needed for.
pid = os.posix_spawn("/bin/sleep", ["sleep", "60"], {}, setpgroup=0)
os.write(note, b"%d\\n" % pid)
`;

for (const [name, command, limits, status] of [
  ['ends', 'python3 hide.py; sleep 60 & echo $! >> pids; nohup sleep 60 & echo $! >> pids', {}, 'exited'],
  ['stopped', 'trap "" TERM; python3 hide.py; sleep 60', { timeoutMs: 1500 }, 'timed_out'],
] as const)
  test(`no_survivors.${name}`, ON_MAC, async (t) => {
    const lab = sandboxLab(t);
    writeFileSync(join(lab.files, 'hide.py'), HIDE);
    const r = await lab.run(command, { limits });
    const pids = pidsIn(join(lab.files, 'pids'));
    assert.equal(r.status, status);
    assert.ok(pids.length >= 2, r.text);
    assert.deepEqual(pids.filter(alive), []);
    assert.deepEqual(lab.lines, []);
    assert.ok(!existsSync(join(r.folder, 'processes.json')));
  });

test('no_survivors.supervisor_killed', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  writeFileSync(join(lab.files, 'hide.py'), HIDE);
  // The job ends the one process that could tell which others belong to it.
  const r = await lab.run(
    'python3 hide.py; sleep 1.5; up=$PPID; /usr/bin/perl -e "kill 9, getppid()" & kill -KILL -- 0 $PPID; sleep 60',
  );
  assert.equal(r.status, 'killed');
  assert.deepEqual(pidsIn(join(lab.files, 'pids')).filter(alive), []);
});

test('no_survivors.neighbour', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const other = spawn('/bin/sleep', ['60'], { stdio: 'ignore', detached: true });
  t.after(() => other.kill('SIGKILL'));
  const pid = other.pid ?? 0;
  const [quick] = await Promise.all([
    lab.run(`kill -KILL ${pid}; echo tried`),
    lab.run('sleep 0.5; echo two'),
  ]);
  assert.match(quick.text, /not permitted[^]*tried/);
  assert.ok(alive(pid), 'a process of somebody else was left alone');
});

test('no_survivors.daemon_killed', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const workspaces = join(lab.root, 'workspaces');
  const files = join(workspaces, 'run_01JZ0000000000000000000000/files');
  const child = spawn(process.execPath, [
    join(import.meta.dirname, '../support/job-child.ts'),
    ...[workspaces, 'sleep 60 & echo $! >> pids; echo $$ >> pids; echo ready > ready; wait'],
  ]);
  for (let n = 0; n < 100 && !existsSync(join(files, 'ready')); n++) await wait(100);
  await wait(800);
  const pids = pidsIn(join(files, 'pids'));
  assert.equal(pids.length, 2);
  child.kill('SIGKILL');
  await once(child, 'exit');
  // The supervisor sees that nobody gives orders any more; the next start clears what it could not.
  for (let n = 0; n < 30 && pids.some(alive); n++) await wait(100);
  assert.deepEqual(pids.filter(alive), []);
  assert.equal(await endLeftovers(workspaces, { info: () => undefined, error: () => undefined }), 0);
  assert.ok(!existsSync(join(workspaces, 'run_01JZ0000000000000000000000/jobs/one/processes.json')));
});

test('leftovers.reused_id', ON_MAC, async (t) => {
  const other = spawn('/bin/sleep', ['60'], { stdio: 'ignore' });
  t.after(() => other.kill('SIGKILL'));
  const pid = other.pid ?? 0;
  const now = await processes();
  assert.equal(endExactly({ pid, started: 'Mon Jan  1 00:00:00 2001' }, now), false);
  assert.ok(alive(pid));
  const mine = now.find((p) => p.pid === pid);
  assert.ok(mine !== undefined && endExactly(mine, now));
  await once(other, 'exit');
});

test('job.cancelled', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const stop = new AbortController();
  const run = lab.run('sleep 60 & echo $! >> pids; wait', { signal: stop.signal });
  for (let n = 0; n < 50 && !existsSync(join(lab.files, 'pids')); n++) await wait(50);
  stop.abort();
  assert.equal((await run).status, 'cancelled');
  assert.deepEqual(pidsIn(join(lab.files, 'pids')).filter(alive), []);
  const never = await lab.run('echo x > ran', { signal: AbortSignal.abort() }).catch(() => null);
  assert.ok(never === null && !existsSync(join(lab.files, 'ran')));
});

for (const [name, command, limits] of [
  ['time', 'sleep 60', { timeoutMs: 700 }],
  ['output', 'yes', { outputBytes: 100_000 }],
  [
    'memory',
    `python3 -c 'import time; x = bytearray(300_000_000); time.sleep(60)'`,
    { memoryBytes: 2 ** 27 },
  ],
  ['processes', 'for i in {1..12}; do sleep 60 & done; wait', { processes: 5 }],
  [
    'disk',
    'for i in {1..90}; do head -c 1000000 /dev/zero > f$i; sleep 0.05; done; wait',
    { writtenBytes: 5e6 },
  ],
] as const)
  test(`limits.${name}`, ON_MAC, async (t) => {
    const r = await sandboxLab(t).run(command, { limits });
    if (name === 'processes' && r.limit === undefined)
      assert.match(r.text, /Resource temporarily unavailable/);
    else assert.equal(r.limit, name);
    assert.ok(r.text.length <= 100_000 && r.durationMs < 15_000);
  });

test('clean_env', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  process.env['XINU_TEST_CANARY'] = 'canary-of-the-daemon';
  t.after(() => delete process.env['XINU_TEST_CANARY']);
  const r = await lab.run('/usr/bin/env; echo "HOME=$HOME"');
  assert.ok(!r.text.includes('canary-of-the-daemon'));
  assert.ok(r.text.includes(`HOME=${lab.tmp}`));
  assert.ok(!/SSH|TOKEN|KEY=|XINU/.test(r.text));
});

test('shell.args_clean', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const canary = randomUUID();
  const run = lab.run(`x='${canary}'; echo ready > ready; sleep 1.5; echo "$x"`);
  for (let n = 0; n < 50 && !existsSync(join(lab.files, 'ready')); n++) await wait(50);
  const ps = spawn('/bin/ps', ['-axEwwo', 'command'], { stdio: ['ignore', 'pipe', 'ignore'] });
  let seen = '';
  ps.stdout.on('data', (d) => (seen += String(d)));
  await once(ps, 'close');
  const { text } = await run;
  assert.ok(seen.includes('sandbox-exec') || seen.includes('supervisor.sh'), 'the job was seen');
  assert.ok(!seen.includes(canary) && !seen.includes(lab.mount));
  assert.ok(text.includes(canary));
});
