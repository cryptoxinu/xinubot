import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { systemClock } from '../../src/clock.ts';
import { KeeperLink } from '../../src/tools/shell/keeper-link.ts';
import { endLeftovers } from '../../src/tools/shell/runner.ts';
import { ON_MAC, sandboxLab } from '../support/sandbox-lab.ts';

/** The Python of Apple's tools, which a job has as well. */
const PY = '/Library/Developer/CommandLineTools/usr/bin/python3';
const pidsIn = (path: string): number[] =>
  existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map(Number) : [];
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
test('containment.stopped_supervisor', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  // The job halts its first process. Its time is 1.5 seconds all the same.
  writeFileSync(
    join(lab.files, 'halt.py'),
    'import os\nopen("pids","w").write("%d\\n" % os.getpgrp())\nos.kill(os.getppid(), 17)\n',
  );
  const ended = lab.run('python3 halt.py; sleep 40', { limits: { timeoutMs: 1500 } }).then((r) => r.status);
  const r = await Promise.race([ended, wait(15_000, 'never came back')]);
  assert.equal(r, 'timed_out');
  assert.equal(pidsIn(join(lab.files, 'pids')).length, 1, 'it did try to halt it');
});

const ESCAPE = `
import os, sys, time
if len(sys.argv) > 1:
    open("ready", "w").close()
    while not os.path.exists("go"): time.sleep(0.005)
pid = os.posix_spawn("/bin/sleep", ["sleep", "30"], {}, setpgroup=0)
with open("pids.new", "w") as f: f.write("%d\\n" % pid)
os.rename("pids.new", "pids")
if len(sys.argv) == 1:
    # One exact process of the test that is not of the job, and then the first process of the job.
    try: os.kill(int(open("decoy").read()), 9)
    except PermissionError: open("refused", "w").close()
    os.kill(os.getppid(), 9)
`;

test('containment.leaves_and_ends_the_supervisor', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  writeFileSync(join(lab.files, 'e.py'), ESCAPE);
  const decoy = spawn('/bin/sleep', ['60'], { stdio: 'ignore' });
  t.after(() => decoy.kill('SIGKILL'));
  writeFileSync(join(lab.files, 'decoy'), String(decoy.pid));
  const r = await lab.run('sleep 1; python3 e.py; echo went on');
  // It did end the first process, and no more than that.
  assert.deepEqual([r.status, r.text], ['killed', '']);
  assert.ok(existsSync(join(lab.files, 'refused')) && alive(decoy.pid ?? 0));
  const pids = pidsIn(join(lab.files, 'pids'));
  assert.equal(pids.length, 1, r.text);
  assert.deepEqual(pids.filter(alive), []);
});

test('containment.leaves_as_the_daemon_dies', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const workspaces = join(lab.root, 'workspaces');
  const files = join(workspaces, 'run_01JZ0000000000000000000000/files');
  mkdirSync(files, { recursive: true });
  writeFileSync(join(files, 'e.py'), ESCAPE);
  // As `job-child.ts`, with the developer tools, for Python.
  const src = join(import.meta.dirname, '../../src');
  const daemon = `
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { systemClock } from '${src}/clock.ts';
    import { developerTools, jobEnvironment } from '${src}/tools/shell/developer.ts';
    import { JOB_LIMITS, MacSandbox } from '${src}/tools/shell/runner.ts';
    const [files, folder] = process.argv.slice(1);
    mkdirSync(folder, { recursive: true });
    writeFileSync(folder + '/command', 'python3 e.py wait; sleep 30');
    const developer = developerTools();
    const sandbox = new MacSandbox({ clock: systemClock, log: { info() {}, error() {} }, developer, runtime: null });
    sandbox.holds(true);
    const reach = { readFiles: [], readRoots: [], writeRoots: [files], noStart: [], noRead: [] };
    const job = { folder, commandFile: folder + '/command', cwd: files, env: jobEnvironment(files, developer) };
    await sandbox.run({ ...job, reach, limits: JOB_LIMITS }, new AbortController().signal);`;
  const jobs = join(workspaces, 'run_01JZ0000000000000000000000/jobs/one');
  const child = spawn(process.execPath, ['--input-type=module', '-e', daemon, files, jobs], {
    stdio: 'ignore',
  });
  for (let n = 0; n < 200 && !existsSync(join(files, 'ready')); n++) await wait(50);
  await wait(500);
  writeFileSync(join(files, 'go'), '');
  for (let n = 0; n < 2000 && !existsSync(join(files, 'pids')); n++) await wait(1);
  child.kill('SIGKILL');
  await once(child, 'exit');
  await wait(1500);
  const log = { info: () => undefined, error: () => undefined };
  assert.deepEqual(await endLeftovers(workspaces, { clock: systemClock, log }), []);
  const pids = pidsIn(join(files, 'pids'));
  assert.equal(pids.length, 1);
  assert.deepEqual(pids.filter(alive), []);
});

test('containment.passes_itself_on', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  // One process that is another one every few milliseconds. It ends by itself after 5 seconds, or 200 forks.
  writeFileSync(
    join(lab.files, 'relay.py'),
    `import os, time
open("pids", "w").write("%d\\n" % os.getpgrp())
end = time.time() + 5
for n in range(200):
    if time.time() > end or os.fork(): os._exit(0)
    time.sleep(0.005)
    open("beat", "w").write(str(n))
`,
  );
  writeFileSync(
    join(lab.files, 'start.py'),
    'import os\nos.posix_spawnp("python3", ["python3", "relay.py"], os.environ, setpgroup=0)\n',
  );
  await lab.run('python3 start.py; while [ ! -e beat ]; do sleep 0.05; done');
  const beat = (): string => readFileSync(join(lab.files, 'beat'), 'utf8');
  const before = beat();
  await wait(1000);
  assert.equal(beat(), before, 'it still writes after the end of its job');
  assert.ok(Number(before) < 199, 'it had not come to its own end');
  assert.deepEqual(lab.lines, []);
});

test('containment.jobs_side_by_side', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  // It is at work until it is told to end, so that the other one runs beside it for certain.
  const slow = lab.run('echo $$ > pids; while [ ! -e go ]; do sleep 0.05; done; echo whole');
  for (let n = 0; n < 100 && pidsIn(join(lab.files, 'pids')).length === 0; n++) await wait(50);
  const [pid] = pidsIn(join(lab.files, 'pids'));
  assert.ok(pid !== undefined && pid > 1 && alive(pid), 'the first job is at work');
  const other = await lab.run(`kill -0 ${pid} && echo reached; kill -KILL ${pid} && echo ended; echo end`);
  assert.ok(alive(pid), 'it still is, after the other one');
  writeFileSync(join(lab.files, 'go'), '');
  assert.match(other.text, /end\n$/);
  assert.doesNotMatch(other.text, /reached|ended/);
  assert.equal((await slow).text, 'whole\n');
});

test('containment.memory_left_behind', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const py = (what: string): string => `import ctypes\nc = ctypes.CDLL(None)\n${what}\n`;
  const outside = (what: string): string => execFileSync(PY, ['-c', py(what)], { encoding: 'utf8' });
  const make = 'c.shmget(0, 4096, 0o1600)';
  const remove = (id: string): string => `c.shmctl(${id}, 0, None)`;
  // Outside the sandbox the same call makes some, and it can be taken away once.
  assert.equal(outside(`i = ${make}\nprint(i >= 0, ${remove('i')}, ${remove('i')})`), 'True 0 -1\n');
  writeFileSync(join(lab.files, 'm.py'), py(`print(${make})`));
  const r = await lab.run('python3 m.py');
  assert.deepEqual([r.status, r.exitCode], ['exited', 0], r.text);
  assert.match(r.text, /^(?:-1|\d+)\n$/, 'the job has asked for some');
  // It got none, or what it got went with it.
  const id = r.text.trim();
  if (id !== '-1')
    assert.equal(
      outside(`print(${remove(id)})`),
      '-1\n',
      'shared memory of the job was still there after its end',
    );
});

const BAD_KEEPER = join(import.meta.dirname, '../support/bad-keeper.ts');

test('containment.silent_keeper', ON_MAC, async (t) => {
  const beside = mkdtempSync(join(tmpdir(), 'xinu-keeper-'));
  t.after(() => rmSync(beside, { recursive: true, force: true }));
  const lab = sandboxLab(t, undefined, [BAD_KEEPER, beside]);
  // The first one is silent when it should end the job, so a second one does.
  writeFileSync(join(beside, 'bad'), 'end once');
  const r = await lab.run('sleep 20 & echo $! > pids; echo done');
  assert.deepEqual([r.status, r.text], ['exited', 'done\n']);
  const pids = pidsIn(join(lab.files, 'pids'));
  assert.equal(pids.length, 1);
  assert.deepEqual(pids.filter(alive), []);
  assert.ok(await lab.sandbox.available());
  // Nobody can see the job, so it does not go on. It had begun, and that is what is said.
  writeFileSync(join(beside, 'bad'), 'look');
  await assert.rejects(lab.run('sleep 20'), { code: 'outcome_unknown' });
});

/** An invented name that is no mark of ours and that nobody has. A name of the system must never stand here. */
test('containment.mark_that_is_none', ON_MAC, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'xinu-keeper-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mark = 'xinu.job.invented-for-this-test';
  const kept = await KeeperLink.start(mark, { clock: systemClock, records: null });
  t.after(() => kept?.keeper.close());
  assert.ok(kept === null, 'the keeper takes it');
  // The start does not even call a keeper for it.
  const job = join(root, 'run_01JZ0000000000000000000000/jobs/one');
  mkdirSync(job, { recursive: true });
  writeFileSync(join(job, 'job.json'), JSON.stringify({ mark }));
  const called = join(root, 'called');
  const program = join(root, 'keeper.mjs');
  writeFileSync(
    program,
    `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(called)}, '');`,
  );
  const errors: string[] = [];
  const log = { info: () => undefined, error: (event: string) => void errors.push(event) };
  assert.deepEqual(await endLeftovers(root, { clock: systemClock, log, keeper: [program] }), []);
  assert.deepEqual([existsSync(called), existsSync(job), errors], [false, false, ['shell.leftovers']]);
});

test('containment.keeper_of_a_folder_that_is_gone', ON_MAC, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'xinu-keeper-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const start = async (records: string): Promise<KeeperLink | null> => {
    const kept = await KeeperLink.start(`xinu.job.${randomUUID()}`, { clock: systemClock, records });
    t.after(() => kept?.keeper.close());
    return kept?.keeper ?? null;
  };
  assert.ok((await start(join(root, 'data', 'run', 'processes'))) === null, 'it works without its folder');
  assert.ok(!existsSync(join(root, 'data')), 'a keeper that starts late brings no data folder back');
  mkdirSync(join(root, 'run'));
  const records = join(root, 'run', 'processes');
  const keeper = await start(records);
  assert.equal(readdirSync(records).length, 1);
  // Its end takes its record away.
  keeper?.close();
  for (let n = 0; n < 200 && readdirSync(records).length > 0; n++) await wait(50);
  assert.deepEqual(readdirSync(records), []);
});

test('containment.stop_has_an_end', ON_MAC, async (t) => {
  const beside = mkdtempSync(join(tmpdir(), 'xinu-keeper-'));
  t.after(() => rmSync(beside, { recursive: true, force: true }));
  const lab = sandboxLab(t, undefined, [BAD_KEEPER, beside]);
  writeFileSync(join(beside, 'bad'), 'end');
  const all = [1, 2, 3].map((n) => lab.run(`echo > ready${n}; sleep 20`).catch(() => null));
  const ready = (): boolean => [1, 2, 3].every((n) => existsSync(join(lab.files, `ready${n}`)));
  for (let n = 0; n < 200 && !ready(); n++) await wait(50);
  assert.ok(ready(), 'all three are at work');
  await wait(500);
  const began = Date.now();
  await lab.sandbox.stop();
  assert.ok(Date.now() - began < 7000);
  await Promise.all(all);
  assert.equal(await lab.sandbox.available(), false);
});
