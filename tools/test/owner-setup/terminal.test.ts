import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../../src/lib.ts';
import { scratchDir } from '../helpers.ts';

const TERMINAL = pathToFileURL(join(ROOT, 'tools', 'src', 'owner-setup', 'terminal.ts')).href;
const CONTROL_C = '\u0003';
const CONTROL_D = '\u0004';

/** Starts one of the questions in a real terminal, types when it stands there, and gives all that was on the screen. */
function screen(t: TestContext, how: 'ask' | 'hidden' | 'wait', typed: string): Promise<string> {
  const dir = scratchDir(t);
  const program = join(dir, 'program.ts');
  writeFileSync(
    program,
    `import { ask, hidden, lastWords, speakWhenStopped } from ${JSON.stringify(TERMINAL)};
speakWhenStopped(${JSON.stringify(dir)});
const wait = async (question) => { console.log(question); await new Promise(() => setInterval(() => {}, 1000)); };
try {
  console.log('it was', await { ask, hidden, wait }.${how}('ready? '));
} catch (e) {
  for (const line of lastWords(e, ${JSON.stringify(dir)})) console.error(line);
}
`,
  );
  const line = [process.execPath, program];
  // What Node gives a child to read from is a socket, and since macOS 27 `script` ends at once on one. `cat` hands it a pipe.
  const [file, args] =
    process.platform === 'darwin'
      ? [
          '/bin/bash',
          ['-c', 'exec /usr/bin/script -q /dev/null "$@" < <(cat 2>/dev/null)', 'script', ...line],
        ]
      : ['/usr/bin/script', ['-qc', line.join(' '), '/dev/null']];
  const child = spawn(file, args, { stdio: 'pipe' });
  t.after(() => child.kill('SIGKILL'));
  return new Promise((resolve, reject) => {
    let all = '';
    let isTyped = false;
    const read = (b: Buffer): void => {
      all += b.toString('utf8');
      if (isTyped || !all.includes('ready? ')) return;
      isTyped = true;
      child.stdin.write(typed);
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('error', reject);
    child.on('close', () => resolve(all));
  });
}
const LIMIT = { timeout: 60_000 };

test('owner-setup.terminal: whoever stops it is told where the private keys lie', LIMIT, async (t) => {
  const stops = [
    ['ask', CONTROL_C],
    ['ask', CONTROL_D],
    ['hidden', CONTROL_C],
    ['wait', CONTROL_C],
  ] as const;
  for (const [how, key] of stops) {
    const words = await screen(t, how, key);
    const name = `${how} ${JSON.stringify(key)}: ${words}`;
    assert.match(words, /It stopped: You stopped it/, name);
    assert.match(words, /private keys lie here, closed to other users of this Mac: \/.*xinu-tools-/, name);
  }
});

test('owner-setup.terminal: a line comes back, and a hidden one is not on the screen', LIMIT, async (t) => {
  assert.match(await screen(t, 'ask', 'a word\r'), /it was a word/);
  const words = await screen(t, 'hidden', 'secrex\u007ft\r');
  assert.equal(words.split('secret').length, 2, 'only where this test prints it');
  assert.doesNotMatch(words, /secrex/);
});
