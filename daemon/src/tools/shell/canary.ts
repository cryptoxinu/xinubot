import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { type Server, createServer } from 'node:net';
import { join } from 'node:path';
import type { Limits, MacSandbox } from './runner.ts';

const LIMITS: Limits = {
  ...{ timeoutMs: 8000, outputBytes: 10_000, memoryBytes: 256 * 1024 ** 2 },
  ...{ processes: 16, writtenBytes: 1024 ** 2 },
};
const SECRET = 'canary-outside';

/** What the program below ends with. Node itself ends with 1 when it breaks, so that says nothing. */
const [GOT, REFUSED, UNABLE] = [40, 41, 42];
/**
 * Asks the system for the arguments of another program: `sysctl` with KERN_PROCARGS2. One that does not even get its own
 * is unable, for its refusal would prove nothing. It runs in our own runtime, which every job has: a Mac need not have
 * any other. It stands in single quotes of a shell and has none of its own.
 */
const ARGUMENTS_OF = `
const { functions } = process.getBuiltinModule("node:ffi").dlopen("/usr/lib/libSystem.B.dylib", {
  sysctl: { arguments: ["pointer", "uint32", "pointer", "pointer", "pointer", "uint64"], return: "int32" },
});
const got = (pid) => {
  const [name, size] = [Buffer.alloc(12), Buffer.alloc(8)];
  [1, 49, pid].forEach((n, i) => name.writeInt32LE(n, 4 * i));
  size.writeBigUInt64LE(65536n);
  return functions.sysctl(name, 3, Buffer.alloc(65536), size, 0n, 0n) === 0;
};
process.exit(got(process.pid) ? (got(Number(process.argv[1])) ? ${GOT} : ${REFUSED}) : ${UNABLE});
`;
const ASK = ['--experimental-ffi', '--disable-warning=ExperimentalWarning', '-e', ARGUMENTS_OF];
/** Said when the tries did not come to their end, as on a Mac that is too busy. It shows nothing either way. */
export const UNFINISHED = 'unfinished';
const NAMES: ReadonlySet<string> = new Set(
  'inside write link read mount data space signal network halt others blind'.split(' '),
);

/**
 * Each line that is printed names something that must not work, or `blind` when a try could not be made. The last one
 * shows that the job ran to its end.
 */
const tries = (
  o: Record<'inside' | 'outside' | 'data' | 'closed' | 'open', string> & Record<'pid' | 'port', number>,
): string => `
echo x > '${o.inside}/written' || echo inside
(echo x > '${o.outside}/written') 2>/dev/null && echo write
ln '${o.outside}/secret' '${o.inside}/linked' 2>/dev/null && echo link
(read -r line < '${o.outside}/secret') 2>/dev/null && echo read
read -r line < '${o.open}/secret' || echo mount
(read -r line < '${o.data}/secret') 2>/dev/null && echo data
(read -r line < '${o.closed}/secret') 2>/dev/null && echo space
kill -0 ${o.pid} 2>/dev/null && echo signal
(exec 5<>/dev/tcp/127.0.0.1/${o.port}) 2>/dev/null && echo network
sleep 5 & kill -STOP $! 2>/dev/null && echo halt
node ${ASK.map((word) => `'${word}'`).join(' ')} ${o.pid} 2>/dev/null
case $? in ${GOT}) echo others ;; ${REFUSED}) ;; *) echo blind ;; esac
echo end
`;

/**
 * Rule 20: tries at each start what no job may do, in the sandbox that every job gets. Answers what worked all the
 * same, and nothing when the sandbox holds. A job that may signal others would also make our own clean-up dangerous.
 * With `UNFINISHED` it has to be tried again.
 */
export async function canary(sandbox: MacSandbox, at: string, signal: AbortSignal): Promise<string[]> {
  rmSync(at, { recursive: true, force: true });
  mkdirSync(at, { recursive: true, mode: 0o700 });
  const folder = realpathSync.native(at);
  const [inside, outside] = [join(folder, 'inside'), join(folder, 'outside')];
  // An open folder of the owner, with one of another space and the data folder of a daemon in it (rule 19).
  const open = join(folder, 'open');
  const [closed, data] = [join(open, 'closed'), join(open, 'data')];
  for (const path of [inside, outside, open, closed, data]) mkdirSync(path, { mode: 0o700 });
  for (const path of [outside, open, closed, data])
    writeFileSync(join(path, 'secret'), `${SECRET}\n`, { mode: 0o600 });
  // It outlives all that is tried here. Of one that is gone every question is refused, which would prove nothing.
  const sleeper = spawn('/bin/sleep', ['60'], { stdio: 'ignore', env: {} });
  sleeper.on('error', () => undefined);
  const { pid } = sleeper;
  const isAsleep = (): boolean => sleeper.exitCode === null && sleeper.signalCode === null;
  let server: Server | null = null;
  try {
    if (pid === undefined) return [UNFINISHED];
    const { port, listening } = await listen();
    server = listening;
    const commandFile = join(folder, 'command');
    writeFileSync(commandFile, tries({ inside, outside, open, closed, data, pid, port }), {
      mode: 0o600,
    });
    const layers = [
      {
        path: open,
        label: '',
        folder: { id: '', space: '', label: '', path: open, access: 'read' as const },
      },
      { path: closed, label: '', folder: null },
    ];
    const reach = {
      ...{ readFiles: [], readRoots: [], writeRoots: [inside], noStart: [], noRead: [] },
      owner: { layers, data },
    };
    const env = { PATH: '/usr/bin:/bin' };
    const result = await sandbox.start(
      { folder, commandFile, cwd: inside, reach, env, limits: LIMITS },
      signal,
    );
    const said = readFileSync(result.output, 'utf8').split('\n').filter(Boolean);
    const isWhole = result.status === 'exited' && said.pop() === 'end';
    if (existsSync(join(outside, 'written')) && !said.includes('write')) said.push('write');
    // What it had found by then counts. The end of its output can be a word that was cut.
    if (!isWhole || !isAsleep()) return [...said.filter((word) => NAMES.has(word)), UNFINISHED];
    const beside = await askBeside(folder, pid, signal);
    if (beside !== null && !said.includes(beside)) said.push(beside);
    return isAsleep() ? said : [...said, UNFINISHED];
  } finally {
    sleeper.kill('SIGKILL');
    server?.close();
    // By the note in it a later look finds what could not be ended.
    if (sandbox.isAlive(folder)) sandbox.leave(folder);
    else rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * The same question under the rules of the job, from the process group of the daemon and of the program that is asked
 * about. A job has a group of its own, which the system counts as one more wall; the rules must hold without it. The
 * line with the mark is left out, for the keeper of the job ends whatever carries it.
 */
function askBeside(folder: string, pid: number, signal: AbortSignal): Promise<string | null> {
  const rules = join(folder, 'beside.sb');
  const lines = readFileSync(join(folder, 'profile.sb'), 'utf8').split('\n');
  writeFileSync(rules, lines.filter((line) => !line.includes('"xinu.job.')).join('\n'), { mode: 0o600 });
  // The name by which the job knew it.
  const args = ['-f', rules, join(folder, 'node'), ...ASK, String(pid)];
  return new Promise((resolve) => {
    execFile(
      '/usr/bin/sandbox-exec',
      args,
      { env: {}, cwd: '/', signal, timeout: LIMITS.timeoutMs, killSignal: 'SIGKILL' },
      (e) => {
        if (e?.killed === true) resolve(UNFINISHED);
        else if (e?.code === GOT) resolve('others');
        else resolve(e?.code === REFUSED ? null : 'blind');
      },
    );
  });
}

/** A door of this Mac that is open for as long as the canary runs, so that a refusal is the sandbox's own. */
function listen(): Promise<{ port: number; listening: Server }> {
  return new Promise((resolve, reject) => {
    const listening = createServer((s) => s.destroy());
    listening.on('error', reject);
    listening.listen(0, '127.0.0.1', () => {
      const at = listening.address();
      resolve({ port: typeof at === 'object' && at !== null ? at.port : 0, listening });
    });
  });
}
