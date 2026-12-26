/**
 * What has to be made once at Apple and GitHub before Xinu Bot can be built and signed there. For the person whose
 * accounts these are, on their own Mac, through `scripts/owner-setup.sh`:
 *
 *   main.ts <owner/name>        the sitting
 *   main.ts move <owner/name>   puts what it made into another repository
 *
 * It needs no package of this repository. It creates and never changes or removes anything at Apple, shows no key and
 * gives none to another program as an argument.
 */
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout } from 'node:timers/promises';
import { Keychain } from './kept.ts';
import type { Outside } from './outside.ts';
import { move, sitting } from './sitting.ts';

const { stdin, stdout } = process;

async function ask(question: string): Promise<string> {
  const lines = createInterface({ input: stdin, output: stdout });
  try {
    return await lines.question(question);
  } finally {
    lines.close();
  }
}

/** Reads a line that the terminal does not show. */
function hidden(question: string): Promise<string> {
  stdout.write(question);
  return new Promise((resolve, reject) => {
    let typed = '';
    const end = (): void => {
      stdin.off('data', read);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\n');
    };
    const read = (b: Buffer): void => {
      for (const c of b.toString('utf8')) {
        if (c === '\r' || c === '\n' || c === '\u0003') {
          end();
          if (c === '\u0003') reject(new Error('Stopped'));
          else resolve(typed);
          return;
        }
        typed = c === '\u007f' ? typed.slice(0, -1) : typed + c;
      }
    };
    stdin.setRawMode(true);
    stdin.on('data', read);
    stdin.resume();
  });
}

/** Its own words go to the person; what goes in is never among them. */
function gh(args: readonly string[], input = ''): string {
  try {
    return execFileSync('gh', args, {
      ...{ input, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (e) {
    const { stderr = '', code } = e as { stderr?: string; code?: string };
    if (code === 'ENOENT') throw new Error('The program gh of GitHub is not on this Mac', { cause: e });
    throw new Error(`GitHub refused: ${stderr.trim().split('\n').at(-1) ?? 'without a reason'}`, {
      cause: e,
    });
  }
}

const isMove = process.argv[2] === 'move';
try {
  if (process.platform !== 'darwin' || !stdin.isTTY || !stdout.isTTY)
    throw new Error('Start this in Terminal, on your own Mac');
  process.umask(0o077);
  const library = join(homedir(), 'Library');
  const outside: Outside = {
    ...{ gh, ask, hidden, sleep: (ms) => setTimeout(ms) },
    repository: process.argv[isMove ? 3 : 2] ?? '',
    keep: new Keychain(join(library, 'Keychains', 'login.keychain-db'), { asks: true }),
    say: (line) => console.log(line),
    open: (what) => void execFileSync('/usr/bin/open', 'page' in what ? [what.page] : ['-R', what.file]),
    leaveOut: (path) => {
      try {
        execFileSync('/usr/bin/tmutil', ['addexclusion', path], { stdio: 'pipe' });
      } catch {
        console.log(`  Time Machine would not leave this out of a backup: ${path}`);
      }
    },
    downloads: join(homedir(), 'Downloads'),
    folder: join(library, 'Application Support', 'Xinu Setup'),
    at: {
      apple: 'https://api.appstoreconnect.apple.com',
      anthropic: 'https://api.anthropic.com',
      openai: 'https://api.openai.com',
    },
  };
  await (isMove ? move : sitting)(outside);
} catch (e) {
  console.error(`\nIt stopped: ${e instanceof Error ? e.message : String(e)}`);
  console.error(
    'Nothing at Apple was changed or removed. What was made stays and is used when you start again.',
  );
  process.exitCode = 1;
}
