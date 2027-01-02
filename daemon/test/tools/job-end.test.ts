import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { type TestContext, test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { jobEnvironment } from '../../src/tools/shell/developer.ts';
import { JOB_LIMITS, endLeftovers } from '../../src/tools/shell/runner.ts';
import { ON_MAC, sandboxLab } from '../support/sandbox-lab.ts';
import { shownOf } from '../support/shown.ts';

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
    assert.ok(!existsSync(join(r.folder, 'job.json')));
  });

test('no_survivors.halt_is_refused', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  writeFileSync(join(lab.files, 'hide.py'), HIDE);
  // The job tries it on children of its own. To end them it is free.
  const r = await lab.run(
    `python3 hide.py; sleep 30 & for s in STOP TSTP TTIN TTOU CONT; do kill -$s $! 2>/dev/null && echo $s; done
    kill $! && echo asked; sleep 30 & kill -KILL $! && echo ended; echo end`,
  );
  assert.deepEqual([r.status, r.exitCode], ['exited', 0]);
  assert.deepEqual(r.text.split('\n').slice(0, 3), ['asked', 'ended', 'end']);
  assert.doesNotMatch(r.text, /STOP|TSTP|TTIN|TTOU|CONT/);
  const pids = pidsIn(join(lab.files, 'pids'));
  assert.ok(pids.length > 0, 'something had left the group');
  assert.deepEqual(pids.filter(alive), []);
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
  // The keeper sees that nobody gives orders any more.
  for (let n = 0; n < 30 && pids.some(alive); n++) await wait(100);
  assert.deepEqual(pids.filter(alive), []);
  const log = { info: () => undefined, error: () => undefined };
  assert.deepEqual(await endLeftovers(workspaces, { clock: systemClock, log }), []);
  assert.ok(!existsSync(join(workspaces, 'run_01JZ0000000000000000000000/jobs/one/job.json')));
});

test('job.cancelled', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const stop = new AbortController();
  const run = lab.run('sleep 60 & echo $! >> pids; wait', { signal: stop.signal });
  const pids = (): number[] => pidsIn(join(lab.files, 'pids'));
  for (let n = 0; n < 200 && pids().length === 0; n++) await wait(50);
  assert.ok(pids().length === 1 && pids().every(alive), 'it is at work');
  stop.abort();
  assert.equal((await run).status, 'cancelled');
  assert.deepEqual(pids().filter(alive), []);
  const never = await lab.run('echo x > ran', { signal: AbortSignal.abort() }).catch(() => null);
  assert.ok(never === null && !existsSync(join(lab.files, 'ran')));
});

test('job.before_start: the real keeper must finish the check before any command runs', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const folder = join(lab.root, 'ws/jobs/checked');
  mkdirSync(folder, { recursive: true });
  const commandFile = join(folder, 'command');
  writeFileSync(commandFile, 'echo yes > ran');
  const changed = new Error('script changed');
  await assert.rejects(
    lab.sandbox.run(
      {
        ...{ folder, commandFile, cwd: lab.files, env: jobEnvironment(lab.tmp, null), limits: JOB_LIMITS },
        reach: { readFiles: [], readRoots: [], writeRoots: [lab.files, lab.tmp], noStart: [], noRead: [] },
        beforeStart: () => Promise.reject(changed),
      },
      t.signal,
    ),
    changed,
  );
  assert.ok(!existsSync(join(lab.files, 'ran')) && !existsSync(join(folder, 'output')));
  assert.equal(lab.sandbox.isAlive(folder), false);
});

/** As on a Mac with much to do: the keeper alone needs two seconds to start. `up`: a file that stands once it began to. */
function slowKeeper(t: TestContext): { program: string; up: string } {
  const beside = mkdtempSync(join(tmpdir(), 'xinu-keeper-'));
  t.after(() => rmSync(beside, { recursive: true, force: true }));
  const [program, up] = [join(beside, 'slow.mjs'), join(beside, 'up')];
  const real = new URL('../../src/tools/shell/keeper.ts', import.meta.url).href;
  writeFileSync(
    program,
    `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(up)}, '');
    await new Promise((r) => setTimeout(r, 2000)); await import(${JSON.stringify(real)});\n`,
  );
  return { program, up };
}

/** `signal` ends a job in any state. `stopping` comes two seconds before it in an act outside, and only keeps it from beginning. */
for (const by of ['signal', 'stopping'] as const)
  test(
    `job.stopped_as_the_keeper_starts: a command that had not begun does not begin after the ${by}`,
    ON_MAC,
    async (t) => {
      const { program, up } = slowKeeper(t);
      const lab = sandboxLab(t, undefined, [program]);
      const folder = join(lab.root, 'ws/jobs/one');
      mkdirSync(folder, { recursive: true });
      const commandFile = join(folder, 'command');
      writeFileSync(commandFile, 'echo x > ran; sleep 1');
      const stop = new AbortController();
      const run = lab.sandbox.run(
        {
          ...{ folder, commandFile, cwd: lab.files, env: jobEnvironment(lab.tmp, null), limits: JOB_LIMITS },
          reach: { readFiles: [], readRoots: [], writeRoots: [lab.files, lab.tmp], noStart: [], noRead: [] },
          ...(by === 'stopping' ? { stopping: stop.signal } : {}),
        },
        by === 'signal' ? stop.signal : new AbortController().signal,
      );
      for (let n = 0; n < 200 && !existsSync(up); n++) await wait(20);
      stop.abort();
      assert.equal((await run).status, 'cancelled');
      assert.ok(!existsSync(join(lab.files, 'ran')) && !existsSync(join(folder, 'output')));
      assert.ok(!lab.sandbox.isAlive(folder));
    },
  );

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

test(
  'limits.time_of_the_command: what it takes to put the sandbox up is not taken from it',
  ON_MAC,
  async (t) => {
    // The keeper alone needs longer to start than the command may take.
    const lab = sandboxLab(t, undefined, [slowKeeper(t).program]);
    const r = await lab.run('echo done', { limits: { timeoutMs: 2000 } });
    assert.deepEqual([r.status, r.text], ['exited', 'done\n']);
  },
);

test('clean_env', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  process.env['XINU_TEST_CANARY'] = 'canary-of-the-daemon';
  t.after(() => delete process.env['XINU_TEST_CANARY']);
  const r = await lab.run('/usr/bin/env; echo "HOME=$HOME"');
  assert.ok(!r.text.includes('canary-of-the-daemon'));
  assert.match(r.text, /^PATH=/m, 'the environment was shown');
  assert.ok(r.text.includes(`HOME=${lab.tmp}`));
  assert.ok(!/SSH|TOKEN|KEY=|XINU/.test(r.text));
});

test('shell.args_clean', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const canary = randomUUID();
  // It says its number and lives until it has been looked at, however slow this Mac is.
  const run = lab.run(
    `x='${canary}'; echo $$ > new; mv new pid; until [ -e seen ]; do sleep 0.1; done; echo "$x"`,
    { limits: { timeoutMs: 120_000 } },
  );
  const pid = join(lab.files, 'pid');
  let isOver = false;
  void run.finally(() => (isOver = true)).catch(() => undefined);
  let shown: ReturnType<typeof shownOf>;
  try {
    while (!isOver && !existsSync(pid)) await wait(20);
    shown = shownOf(Number(readFileSync(pid, 'utf8')));
  } finally {
    writeFileSync(join(lab.files, 'seen'), '');
  }
  const { text } = await run;
  assert.ok(shown('/jobs/1/command'), 'the job was seen');
  assert.ok(!shown(canary), "what the job was told is in nobody's list of processes");
  assert.ok(!shown(lab.mount), "what the job may read is in nobody's list of processes");
  assert.ok(text.includes(canary), 'the job knew it');
});
