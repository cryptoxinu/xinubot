import assert from 'node:assert/strict';
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { profileFor } from '../../src/local-model/sandbox.ts';
import { canary } from '../../src/tools/shell/canary.ts';
import { developerTools } from '../../src/tools/shell/developer.ts';
import { profile } from '../../src/tools/shell/profile.ts';
import type { Job, MacSandbox } from '../../src/tools/shell/runner.ts';
import { ownRuntime } from '../../src/tools/shell/runtime.ts';
import { tryProfile } from '../../src/try/profile.ts';
import { readerRules } from '../../src/web/fetch/page-process.ts';
import { type Lab, ON_MAC, sandboxLab } from '../support/sandbox-lab.ts';

/**
 * No job reads what another program was started with. Every process that is looked at here was started by the test, and
 * of what the system answers only the names of the ways are printed.
 */
const run = promisify(execFile);
const TOOLS = '/Library/Developer/CommandLineTools';
const PY = `${TOOLS}/usr/bin/python3`;
const SANDBOX = '/usr/bin/sandbox-exec';
const [ARGUMENT, VALUE] = ['planted-argument', 'planted-value'];

/** Names each way by which it learns something of the process with this number. */
const LOOK = `
import ctypes, os, sys
c = ctypes.CDLL(None, use_errno=True)
pid = int(sys.argv[1])
buf = ctypes.create_string_buffer(1 << 18); size = ctypes.sizeof(buf)
def ask(*name, room=size):
    mib = (ctypes.c_int * len(name))(*name); n = ctypes.c_size_t(room)
    return buf.raw[:n.value] if c.sysctl(mib, len(name), buf, ctypes.byref(n), None, 0) == 0 else b""
for name, op in (("procargs2", 49), ("procargs", 38)):
    for room in (65536, 4096):
        raw = ask(1, op, pid, room=room)
        if b"${ARGUMENT}" in raw: print(name, "argument")
        if b"${VALUE}" in raw: print(name, "environment")
    n = ctypes.c_size_t(0)
    if c.sysctl((ctypes.c_int * 3)(1, op, pid), 3, None, ctypes.byref(n), None, 0) == 0: print(name, "length")
for name, how, which in (("one", 1, pid), ("all", 0, 0), ("account", 5, os.getuid())):
    if ask(1, 14, how, which): print("kern.proc", name)
for kind, which in ((1, 0), (4, os.getuid()), (6, 0)):
    if c.proc_listpids(kind, which, buf, size) > 0: print("list", kind)
for flavor in range(1, 40):
    if c.proc_pidinfo(pid, flavor, ctypes.c_uint64(0), buf, size) > 0: print("info", flavor)
if c.proc_pidpath(pid, buf, 4096) > 0: print("path")
if c.proc_name(pid, buf, 4096) > 0: print("name")
if c.proc_pidfdinfo(pid, 0, 1, buf, 4096) > 0: print("handle")
if c.proc_regionfilename(pid, ctypes.c_uint64(0), buf, 4096) > 0: print("region")
if c.proc_pid_rusage(pid, 0, buf) == 0: print("usage")
for f in ("task_for_pid", "task_name_for_pid", "task_read_for_pid", "task_inspect_for_pid"):
    port = ctypes.c_uint(0)
    if hasattr(c, f) and getattr(c, f)(c.mach_task_self(), pid, ctypes.byref(port)) == 0: print(f)
print("end")
`;

/** A program with both planted words, in the process group of the test, as the daemon's children are in the daemon's. */
async function planted(t: TestContext, rules?: string): Promise<number> {
  const code = 'console.log(1); setTimeout(() => {}, 6e4)';
  const node = [process.execPath, '-e', code, ARGUMENT];
  const [program = '', ...args] = rules === undefined ? node : [SANDBOX, '-p', rules, ...node];
  const child: ChildProcess = spawn(program, args, {
    ...{ stdio: ['ignore', 'pipe', 'ignore'], env: { PLANTED: VALUE } },
  });
  t.after(() => child.kill('SIGKILL'));
  await new Promise((resolve, reject) => {
    child.stdout?.once('data', resolve);
    child.once('exit', () => reject(new Error('the planted program did not start')));
  });
  return child.pid ?? 0;
}

const lookIn = (lab: Lab): string => {
  const file = join(lab.files, 'look.py');
  writeFileSync(file, LOOK);
  return file;
};
/** Everything of a job but its file access, which differs from job to job. */
const rulesOf = (lab: Lab, mark?: string): string =>
  profile(
    { readFiles: [], readRoots: [], writeRoots: [lab.files, lab.tmp], noStart: [], noRead: [] },
    { developer: developerTools(), ...(mark === undefined ? {} : { mark }) },
  );
/** Without the runner, which gives each job a process group of its own: the rules must hold by themselves. */
const under = async (rules: string, file: string, pid: number): Promise<string> =>
  (await run(SANDBOX, ['-p', rules, PY, file, String(pid)], { env: {}, cwd: '/' })).stdout;

test('other_processes.job', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const [file, pid] = [lookIn(lab), await planted(t)];
  const outside = (await run(PY, [file, String(pid)], { env: {} })).stdout;
  // The look itself works: without the sandbox it finds both words.
  for (const way of ['procargs2 argument', 'procargs2 environment', 'procargs environment', 'kern.proc one'])
    assert.ok(outside.includes(way), way);
  assert.equal((await lab.run(`python3 look.py ${pid}`)).text, 'end\n');
});

test('other_processes.same_group', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const [file, pid] = [lookIn(lab), await planted(t)];
  assert.equal(await under(rulesOf(lab), file, pid), 'end\n');
});

/** Another bot's job, or a connector: they get the same words from us, and are still not one sandbox. */
test('other_processes.twin', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const rules = `${rulesOf(lab, 'xinu.job.twin')}\n(allow process-exec file-read* (literal "${process.execPath}"))
    (allow file-read* (subpath "/opt") (subpath "/usr/local") (subpath "/Users") (subpath "/Volumes"))`;
  const [file, pid] = [lookIn(lab), await planted(t, rules)];
  assert.equal(await under(rules, file, pid), 'end\n');
});

test('other_processes.page_reader', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const [file, pid] = [lookIn(lab), await planted(t)];
  // Whoever takes the reader over has no Python, so the look is let in for this test alone.
  const rules = `${readerRules('xinu.job.test')}
    (allow file-read-metadata) (allow process-exec file-read* (subpath "${TOOLS}")) (allow file-read* (literal "${file}"))`;
  assert.equal(await under(rules, file, pid), 'end\n');
});

test('other_processes.embedder', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const [file, pid] = [lookIn(lab), await planted(t)];
  const rules = `${profileFor({ program: PY, file, socket: join(lab.tmp, 's') })}
    (allow file-read-metadata) (allow process-exec file-read* (subpath "${TOOLS}"))`;
  assert.equal(await under(rules, file, pid), 'end\n');
});

test('other_processes.try', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const [file, pid] = [lookIn(lab), await planted(t)];
  const [door, way] = [join(lab.root, 'model.sock'), join(lab.root, 'gateway.sock')];
  const places = { program: lab.files, data: lab.tmp, door, way };
  const rules = `${tryProfile({ runtime: { program: PY, libraries: [] }, ...places })}
    (allow file-read-metadata file-test-existence) (allow process-exec file-read* (subpath "${TOOLS}"))`;
  assert.equal(await under(rules, file, pid), 'end\n');
});

/** The programs of the system ask in the same ways, some with rights of their own. */
test('other_processes.system_tools', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const pid = await planted(t);
  await run('/usr/bin/logger', ['-t', 'xinu-test', VALUE]);
  const ways = [
    ...[`ps -wwE -p ${pid} -o command`, `./ps -wwE -p ${pid} -o command`, `lsof -p ${pid}`],
    ...[`pgrep -fl ${ARGUMENT}`, `sysctl kern.procargs2.${pid}`, `sample ${pid} 1 -file s.txt`],
    ...[`vmmap ${pid}`, `heap ${pid}`, `leaks ${pid}`, `launchctl procinfo ${pid}`, `footprint ${pid}`],
    ...['log show --last 1m --info', 'ls /cores/', 'ls /Library/Logs/DiagnosticReports/'],
    ...[`osascript -e 'tell application "System Events" to get name of processes'`],
  ];
  const lines = ways.map(
    (way, i) =>
      `${way} >out 2>/dev/null; grep -qE '${VALUE}|${ARGUMENT}|\\.core|\\.ips' out s.txt 2>/dev/null && echo ${i}; rm -f s.txt`,
  );
  const r = await lab.run(`cp /bin/ps ps; ${lines.join('\n')}\necho end`);
  // The shell tells of a copied program that the system ended, with a line of its own.
  assert.deepEqual(
    r.text.split('\n').filter((line) => /^(?:\d+|end)$/.test(line)),
    ['end'],
  );
});

/**
 * Two jobs as they really run. The first has the credential of the proxy in its environment, and a program that it
 * started has inherited that, as what a connector starts inherits from the connector.
 */
test('other_processes.job_to_job', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  lookIn(lab);
  const over = new AbortController();
  const proxy = { id: 'p', host: '127.0.0.1' as const, port: 9, username: 'u', password: VALUE };
  const first = lab.run(
    `node -e 'setTimeout(() => {}, 3e4)' ${ARGUMENT} & sleep 1
    python3 look.py $! >own; echo $$ $! >numbers; wait`,
    { proxy, signal: over.signal },
  );
  const numbers = join(lab.files, 'numbers');
  while (!existsSync(numbers) || !readFileSync(numbers, 'utf8').endsWith('\n')) await wait(50);
  // The credential is there, and the job itself can see it.
  assert.match(readFileSync(join(lab.files, 'own'), 'utf8'), /^procargs2 environment$/m);
  const r = await lab.run('for pid in $(cat numbers); do python3 look.py $pid; done');
  over.abort();
  assert.equal((await first).status, 'cancelled');
  assert.equal(r.text, 'end\nend\n');
});

/** What a job started is its own affair: tools that watch their children go on working. */
test('other_processes.own', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  lookIn(lab);
  const r = await lab.run(
    `PLANTED=${VALUE} node -e 'setTimeout(() => {}, 2e4)' ${ARGUMENT} & sleep 1; python3 look.py $!; kill $!`,
  );
  for (const way of ['procargs2 argument', 'procargs2 environment', 'path', 'usage'])
    assert.ok(r.text.includes(`${way}\n`), way);
  assert.ok(!r.text.includes('list'), 'the numbers of all processes');
});

/** The self-check of each start. It finds rules that hold only because the runner gives a job its own group. */
test('other_processes.canary', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const tried = (change: (rules: string) => string): Promise<string[]> => {
    const sandbox = {
      async start(job: Job, signal: AbortSignal) {
        const result = await lab.sandbox.start(job, signal);
        const file = join(job.folder, 'profile.sb');
        writeFileSync(file, change(readFileSync(file, 'utf8')));
        return result;
      },
      isAlive: () => false,
    } as unknown as MacSandbox;
    return canary(sandbox, join(lab.root, 'canary'), new AbortController().signal);
  };
  assert.deepEqual(await tried((rules) => rules), []);
  assert.deepEqual(
    await tried((rules) => rules.replace('(deny process-info*)', '(deny process-info* (target others))')),
    ['others'],
  );
  // One that can no longer ask proves nothing, and that is no pass.
  const { program } = ownRuntime();
  const none = (rules: string): string => `${rules}\n(deny process-exec (literal "${program}"))`;
  // Taken out: a rule without a target takes back none that names one, on macOS 27.
  const nobody = (rules: string): string => rules.replace('(allow process-info* (target same-sandbox))', '');
  for (const blind of [none, nobody]) assert.deepEqual(await tried(blind), ['blind'], blind.name);
});
