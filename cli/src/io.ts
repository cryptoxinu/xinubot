import type { Json } from '@xinu/proto';
import { createInterface } from 'node:readline';
import { usage } from './failure.ts';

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

export const inputLines = (from: NodeJS.ReadableStream = process.stdin): AsyncIterableIterator<string> =>
  createInterface({ input: from, crlfDelay: Infinity })[Symbol.asyncIterator]();

/** Dates, times and the like in words. */
export const when = (at: Json | undefined): string =>
  typeof at === 'number' ? new Date(at).toISOString().slice(0, 16).replace('T', ' ') : '';
