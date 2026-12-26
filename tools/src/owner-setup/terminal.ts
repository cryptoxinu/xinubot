import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';

const { stdin, stdout } = process;
const stopped = (): Error => new Error('You stopped it');

/** Asks for a line. Control-C and Control-D end the question, for Node would leave it open for ever. */
export async function ask(question: string): Promise<string> {
  const lines = createInterface({ input: stdin, output: stdout });
  try {
    return await new Promise((resolve, reject) => {
      lines.once('close', () => reject(stopped()));
      lines.question(question).then(resolve, () => reject(stopped()));
    });
  } finally {
    lines.close();
  }
}

/** Reads a line that the terminal does not show. */
export function hidden(question: string): Promise<string> {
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
          if (c === '\u0003') reject(stopped());
          else resolve(typed);
          return;
        }
        typed = c === '\u007f' ? typed.slice(0, -1) : typed + c;
      }
    };
    // Before the question, so that nothing is shown of what is typed at once.
    stdin.setRawMode(true);
    stdout.write(question);
    stdin.on('data', read);
    stdin.resume();
  });
}

/** What a person has to know when it ends before its end, by an error or by their own hand. */
export function lastWords(e: unknown, folder: string): string[] {
  return [
    `\nIt stopped: ${e instanceof Error ? e.message : String(e)}`,
    'Nothing at Apple was changed or removed. What was made stays and is used when you start again.',
    ...(existsSync(folder)
      ? [
          `Until it is finished, private keys lie here, closed to other users of this Mac: ${folder}`,
          'Keep that folder and the key files in Downloads: a certificate at Apple is worth nothing without its key.',
        ]
      : []),
  ];
}

/** While it only waits, Control-C would end the program without a word. */
export function speakWhenStopped(folder: string): void {
  process.once('SIGINT', () => {
    for (const line of lastWords(stopped(), folder)) console.error(line);
    process.exit(130);
  });
}
