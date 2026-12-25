/**
 * What has to be made once at Apple and GitHub before Xinu Bot can be built and signed there. For the person whose
 * accounts these are, on their own Mac:
 *
 *   node tools/src/owner-setup/main.ts
 *
 * It needs no package of this repository. It creates and never changes or removes anything at Apple, shows no key and
 * gives none to another program as an argument.
 */
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout } from 'node:timers/promises';
import { ROOT } from '../lib.ts';
import { sitting } from './sitting.ts';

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

try {
  if (process.platform !== 'darwin' || !stdin.isTTY || !stdout.isTTY)
    throw new Error('Start this in Terminal, on your own Mac');
  process.umask(0o077);
  await sitting({
    // Its own words go to the person; what goes in is never among them.
    gh: (args, input = '') =>
      execFileSync('gh', args, { cwd: ROOT, input, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }),
    say: (line) => console.log(line),
    ...{ ask, hidden, sleep: (ms) => setTimeout(ms) },
    open: (what) => void execFileSync('/usr/bin/open', 'page' in what ? [what.page] : ['-R', what.file]),
    downloads: join(homedir(), 'Downloads'),
    folder: join(homedir(), 'Library', 'Application Support', 'Xinu Setup'),
    at: {
      apple: 'https://api.appstoreconnect.apple.com',
      anthropic: 'https://api.anthropic.com',
      openai: 'https://api.openai.com',
    },
  });
} catch (e) {
  console.error(`\nIt stopped: ${e instanceof Error ? e.message : String(e)}`);
  console.error('Nothing at Apple was changed or removed. Start it again when that is put right.');
  process.exitCode = 1;
}
