import type { Json } from '@xinu/proto';
import { createInterface } from 'node:readline';
import { failed, usage } from './failure.ts';

/** Without the signs by which a text could move the cursor, change its colour or write a title (it is not ours). */
export const plain = (text: string): string =>
  // eslint-disable-next-line no-control-regex
  text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');

/** What a command prints: one JSON object per line with `--json`, else words. */
export class Output {
  readonly json: boolean;

  constructor(json: boolean) {
    this.json = json;
  }

  put(value: object, words: string): void {
    this.line(this.json ? JSON.stringify(value) : plain(words));
  }

  line(text: string): void {
    process.stdout.write(`${text}\n`);
  }

  /** For people only. */
  say(words: string): void {
    if (!this.json) this.line(plain(words));
  }

  part(words: string): void {
    if (!this.json) process.stdout.write(plain(words));
  }
}

const MAX_INPUT = 1024 * 1024;

/** All of stdin as one text. */
export async function inputText(): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of process.stdin as AsyncIterable<Buffer>) {
    parts.push(part);
    size += part.length;
    if (size > MAX_INPUT) throw usage('the text is too long');
  }
  const text = Buffer.concat(parts)
    .toString()
    .replace(/\r?\n$/, '');
  if (text.trim() === '') throw usage('give the text on stdin');
  return text;
}

/** A key as somebody types or pastes it. A terminal does not show it, and what asks for it is no part of the output. */
export async function inputSecret(question: string): Promise<string> {
  const from = process.stdin;
  if (!from.isTTY) return inputText();
  // Before the question, so that nothing that is typed after it is shown.
  from.setRawMode(true);
  process.stderr.write(question);
  let typed = '';
  try {
    await new Promise<void>((resolve, reject) => {
      from.on('error', reject).on('end', resolve);
      from.on('data', (part: Buffer) => {
        for (const sign of part.toString()) {
          if (sign === '\r' || sign === '\n') return resolve();
          // Ctrl-C and Ctrl-D come as signs here.
          if (sign === '\u0003' || sign === '\u0004') return reject(failed('stopped'));
          if (sign === '\u007f' || sign === '\b') typed = typed.slice(0, -1);
          else if (sign >= ' ' && typed.length < MAX_SECRET) typed += sign;
        }
      });
    });
    return typed;
  } finally {
    // From here on Ctrl-C ends the program again.
    from.setRawMode(false);
    from.pause().removeAllListeners('data');
    process.stderr.write('\n');
  }
}
const MAX_SECRET = 1000;

export const inputLines = (from: NodeJS.ReadableStream = process.stdin): AsyncIterableIterator<string> =>
  createInterface({ input: from, crlfDelay: Infinity })[Symbol.asyncIterator]();

/** Dates, times and the like in words. */
export const when = (at: Json | undefined): string =>
  typeof at === 'number' ? new Date(at).toISOString().slice(0, 16).replace('T', ' ') : '';
