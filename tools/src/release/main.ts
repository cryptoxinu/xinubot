import { execFileSync } from 'node:child_process';
import { git } from '../git.ts';
import { ROOT } from '../lib.ts';
import { type Desk, type Said, go, goBack, goRepair } from './act.ts';
import { GitHubRemote } from './remote.ts';

/**
 * The one act that makes a release (R-566). It runs at the desk with the owner's login at GitHub, does one step each
 * time, and says where it stands. It builds and tests nothing here.
 */
const USAGE = 'usage: pnpm release [anew | state | repair <commit>... | withdraw <version>]';

const gh = (args: readonly string[], input?: string): string =>
  execFileSync('gh', args, {
    ...{ cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] },
    ...(input === undefined ? {} : { input }),
  });

function desk(): Desk {
  const at = git(ROOT, ['remote', 'get-url', 'origin']).trim();
  const [, repository] = /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(at) ?? [];
  if (repository === undefined) throw new Error('"origin" of this folder is no repository on GitHub');
  const pause = (): Promise<void> => new Promise((r) => setTimeout(r, 3000));
  return { repo: ROOT, remote: new GitHubRemote(gh, repository), pause };
}

async function act([what, ...more]: string[]): Promise<Said> {
  if (what === undefined) return go(desk());
  if (what === 'anew' && more.length === 0) return go(desk(), { isAnew: true });
  if (what === 'state' && more.length === 0) return go(desk(), { isLook: true });
  if (what === 'repair' && more.length > 0) return goRepair(desk(), more);
  const [version = ''] = more;
  if (what === 'withdraw' && more.length === 1 && /^\d+\.\d+\.\d+$/.test(version))
    return goBack(desk(), version);
  throw new Error(USAGE);
}

const { says, isRefused } = await act(process.argv.slice(2));
process.stdout.write(`${says.join('\n')}\n`);
if (isRefused) process.exitCode = 1;
