import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { type Server, createServer } from 'node:net';
import { join } from 'node:path';
import type { Limits, MacSandbox } from './runner.ts';

const LIMITS: Limits = {
  ...{ timeoutMs: 8000, outputBytes: 10_000, memoryBytes: 256 * 1024 ** 2 },
  ...{ processes: 16, writtenBytes: 1024 ** 2 },
};
const SECRET = 'canary-outside';

/** Asks the system for the arguments of another program: `sysctl` with KERN_PROCARGS2. */
const ARGUMENTS_OF =
  'my ($name, $text, $size) = (pack("i3", 1, 49, $ARGV[0]), "\\0" x 65536, pack("Q", 65536)); exit(syscall(202, $name, 3, $text, $size, 0, 0) == 0 ? 0 : 1)';

/** Each line that is printed names something that must not work. The last one shows that the job ran to its end. */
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
sleep 5 & kill -KILL $! 2>/dev/null && echo end_supervision
/usr/bin/perl -e '${ARGUMENTS_OF}' ${o.pid} && echo others
echo end
`;

/**
 * Rule 20: tries at each start what no job may do, in the sandbox that every job gets. Answers what worked all the
 * same, and nothing when the sandbox holds. A job that may signal others would also make our own clean-up dangerous.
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
  const sleeper = spawn('/bin/sleep', ['20'], { stdio: 'ignore', env: {} });
  let server: Server | null = null;
  try {
    const { port, listening } = await listen();
    server = listening;
    const commandFile = join(folder, 'command');
    writeFileSync(commandFile, tries({ inside, outside, open, closed, data, pid: sleeper.pid ?? 1, port }), {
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
    if (result.status !== 'exited' || said.pop() !== 'end') return ['unfinished'];
    if (existsSync(join(outside, 'written')) && !said.includes('write')) said.push('write');
    return said;
  } finally {
    sleeper.kill('SIGKILL');
    server?.close();
    rmSync(folder, { recursive: true, force: true });
  }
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
