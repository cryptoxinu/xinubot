import { XinuError } from '../../../errors.ts';

// How IMAP writes things (RFC 3501 and 9051): lines, with texts of a said length between them.

/** An atom is a string and a text its bytes, so that nobody takes the words of a stranger for a mark of the server. */
export type Value = string | Buffer | null | Value[];
/** What a command is made of: marks of ours as they are, and texts of anybody, which are always quoted. */
export type Arg = string | { text: string };

const MOST_LINE = 1024 * 1024;
const MOST_DEPTH = 100;
const unread = (): XinuError =>
  new XinuError('provider_error', 'the mail service gave an answer that nobody can read');

/** One answer of the server: its lines, and the bytes that stand between them. */
export interface Answer {
  lines: Buffer[];
  literals: Buffer[];
}
/** Reads answers from the pieces in which they come. */
export class Reader {
  readonly #next: () => Promise<Buffer | null>;
  readonly #most: number;
  #have: Buffer = Buffer.alloc(0);

  /** `next`: the next piece, null at the end of the line. `most`: bytes of one answer. */
  constructor(next: () => Promise<Buffer | null>, most: number) {
    [this.#next, this.#most] = [next, most];
  }

  async answer(): Promise<Answer> {
    const [lines, literals]: [Buffer[], Buffer[]] = [[], []];
    let left = this.#most;
    for (;;) {
      const line = await this.#line();
      lines.push(line);
      left -= line.length;
      const n = /\{(\d{1,12})\+?\}$/.exec(line.subarray(-20).toString('latin1'))?.[1];
      if (n === undefined) return { lines, literals };
      left -= Number(n);
      if (left < 0) throw new XinuError('unsupported', 'an answer of the mail service is too large');
      literals.push(await this.#bytes(Number(n)));
    }
  }
  async #line(): Promise<Buffer> {
    let from = 0;
    for (;;) {
      const end = this.#have.indexOf('\n', from);
      if (end >= 0) {
        const line = this.#have.subarray(0, this.#have[end - 1] === 0x0d ? end - 1 : end);
        this.#have = this.#have.subarray(end + 1);
        return line;
      }
      if (this.#have.length > MOST_LINE) throw unread();
      from = this.#have.length;
      this.#have = Buffer.concat([this.#have, await this.#piece()]);
    }
  }
  async #bytes(n: number): Promise<Buffer> {
    const parts = [this.#have];
    let size = this.#have.length;
    // Gathered first and joined once: a file comes in thousands of pieces.
    while (size < n) {
      const piece = await this.#piece();
      parts.push(piece);
      size += piece.length;
    }
    const all = Buffer.concat(parts);
    this.#have = all.subarray(n);
    return all.subarray(0, n);
  }
  async #piece(): Promise<Buffer> {
    const piece = await this.#next();
    if (piece === null) throw new XinuError('tool_failed', 'the connection to the mail service broke off');
    return piece;
  }
}

/** The values of an answer. Atoms keep what stands in square brackets behind them. */
export function valuesIn({ lines, literals }: Answer): Value[] {
  let [n, at, depth] = [0, 0, 0];
  let line = (lines[0] ?? Buffer.alloc(0)).toString('latin1');
  const list = (): Value[] => {
    const out: Value[] = [];
    if (++depth > MOST_DEPTH) throw unread();
    for (;;) {
      while (line[at] === ' ') at += 1;
      const c = line[at];
      if (c === undefined) {
        if (depth > 1) throw unread();
        return out;
      }
      if (c === ')') {
        if (depth === 1) throw unread();
        at += 1;
        depth -= 1;
        return out;
      }
      if (c === '(') {
        at += 1;
        out.push(list());
      } else if (c === '"') out.push(quoted());
      else if (c === '{' && /^\{\d+\+?\}$/.test(line.slice(at))) {
        out.push(literals[n] ?? Buffer.alloc(0));
        n += 1;
        line = (lines[n] ?? Buffer.alloc(0)).toString('latin1');
        at = 0;
      } else out.push(atom());
    }
  };
  const quoted = (): Buffer => {
    let text = '';
    for (at += 1; line[at] !== '"'; at += 1) {
      if (line[at] === '\\') at += 1;
      if (line[at] === undefined) throw unread();
      text += line[at];
    }
    at += 1;
    return Buffer.from(text, 'latin1');
  };
  const atom = (): string | null => {
    const from = at;
    // `BODY[HEADER.FIELDS (FROM TO)]<0>` is one of them.
    for (let inside = false; at < line.length; at += 1) {
      const c = line[at] ?? '';
      if (c === '[') inside = true;
      else if (c === ']') inside = false;
      else if (!inside && /[\s()"]/.test(c)) break;
    }
    const text = line.slice(from, at);
    return /^nil$/i.test(text) ? null : text;
  };
  return list();
}

/** A text between quotes, or null when it has to go as bytes of a said length. */
const inQuotes = (text: string): string | null =>
  /^[\x20-\x7e]*$/.test(text) && text.length <= 1000 ? `"${text.replaceAll(/["\\]/g, '\\$&')}"` : null;
/**
 * The pieces of one command. Between two of them the server has to say that it is ready. No text can end a command and
 * begin another: it stands in quotes without a line break in it, or its length is said before it.
 */
export function piecesOf(tag: string, verb: string, args: readonly (Arg | { bytes: Buffer })[]): Buffer[] {
  const pieces: Buffer[] = [];
  let now: Buffer = Buffer.from(`${tag} ${verb}`);
  for (const a of args) {
    if (typeof a === 'string') {
      if (!/^[\x21-\x7e][\x20-\x7e]*$/.test(a)) throw new Error('no part of a command');
      now = Buffer.concat([now, Buffer.from(` ${a}`)]);
      continue;
    }
    if ('bytes' in a) {
      pieces.push(Buffer.concat([now, Buffer.from(` {${a.bytes.length}}\r\n`)]));
      now = a.bytes;
      continue;
    }
    if (a.text.includes('\0')) throw new XinuError('invalid_argument', 'a text cannot hold this sign');
    const short = inQuotes(a.text);
    if (short !== null) {
      now = Buffer.concat([now, Buffer.from(` ${short}`)]);
      continue;
    }
    const bytes = Buffer.from(a.text);
    pieces.push(Buffer.concat([now, Buffer.from(` {${bytes.length}}\r\n`)]));
    now = bytes;
  }
  return [...pieces, Buffer.concat([now, Buffer.from('\r\n')])];
}

/** The name of a mailbox as people read it. The server writes other letters in a form of its own (RFC 3501, 5.1.3). */
export const nameOfBox = (raw: string): string =>
  raw.replaceAll(/&([A-Za-z0-9+,]*)-/g, (_, code: string) => {
    if (code === '') return '&';
    return new TextDecoder('utf-16be').decode(Buffer.from(code.replaceAll(',', '/'), 'base64'));
  });
