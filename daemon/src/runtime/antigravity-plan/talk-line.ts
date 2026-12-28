/**
 * One running talk of Google's program without a window: one JSON object on each line of its pipes. We send the words of
 * a turn; it tells its first line, each step, and the result of the turn. A program that floods the line or writes what is
 * no message is given up. The protocol has no way to stop a turn, so a stop ends the program.
 */
import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { ServerChild } from '../../tools/shell/runner.ts';
import { MOST_LINE_BYTES, objectOf } from '../codex-plan/rpc.ts';

/** What this start of the program is, and how it is ended with everything that it wrote for this one start. */
export interface Started {
  child: Pick<ServerChild, 'stdin' | 'stdout' | 'stderr' | 'exited'>;
  /** The program's own folder, in which it notes its talks. */
  folder: string;
  end(): Promise<void>;
}

export type Heard = (event: 'init' | 'step_update' | 'result', what: JsonObject) => void;

const NEWLINE = 0x0a;
const EVENTS = ['init', 'step_update', 'result'] as const;
/** Its last words on the other pipe can hold words of the owner. They are looked at once and go into no log. */
const MOST_NOISE = 16 * 1024;
/** What it says when nobody is signed in, before its first line (seen with 1.6.4). */
const NOBODY = /authentication required|authentication failed|not signed in/i;

export class TalkLine {
  /** Settles when nothing more can come. Null: it ended by itself or was ended. */
  readonly over: Promise<XinuError | null>;
  readonly #over = Promise.withResolvers<XinuError | null>();
  readonly #child: Started['child'];
  readonly #heard: Heard;
  #noise = '';
  #parts: Buffer[] = [];
  #bytes = 0;
  #isOpen = true;

  constructor(child: Started['child'], heard: Heard) {
    [this.#child, this.#heard, this.over] = [child, heard, this.#over.promise];
    child.stdout.on('data', (part: Buffer) => this.#take(part));
    child.stderr.on('data', (part: Buffer) => {
      this.#noise = (this.#noise + part.toString('utf8')).slice(-MOST_NOISE);
    });
    // It can go while it is being told something.
    child.stdin.on('error', () => undefined);
    const ended = (): void => this.close();
    child.exited.then(ended, ended);
  }

  get isOpen(): boolean {
    return this.#isOpen;
  }
  /** It went because nobody is signed in. */
  get lacksSignIn(): boolean {
    return NOBODY.test(this.#noise);
  }

  say(content: string): void {
    if (!this.#isOpen || !this.#child.stdin.writable)
      throw new XinuError('provider_error', 'the program has ended');
    this.#child.stdin.write(`${JSON.stringify({ event: 'user', message: { content } })}\n`);
  }

  close(why: XinuError | null = null): void {
    if (!this.#isOpen) return;
    this.#isOpen = false;
    this.#parts = [];
    this.#over.resolve(why);
  }

  #take(part: Buffer): void {
    let from = 0;
    for (let at = part.indexOf(NEWLINE); at >= 0; at = part.indexOf(NEWLINE, from)) {
      this.#parts.push(part.subarray(from, at));
      from = at + 1;
      const line = Buffer.concat(this.#parts).toString('utf8').trim();
      [this.#parts, this.#bytes] = [[], 0];
      if (!this.#isOpen) return;
      if (line !== '') this.#line(line);
    }
    if (!this.#isOpen || from === part.byteLength) return;
    this.#parts.push(part.subarray(from));
    this.#bytes += part.byteLength - from;
    if (this.#bytes > MOST_LINE_BYTES) this.close(nonsense());
  }

  #line(line: string): void {
    let m: JsonObject | null;
    try {
      m = objectOf(JSON.parse(line));
    } catch {
      return this.close(nonsense());
    }
    const event = EVENTS.find((e) => e === m?.['event']);
    // An event of another name is about nothing that is used here.
    // The first line has the name of the talk beside its own part, the others have it within.
    if (event !== undefined)
      this.#heard(event, { conversation_id: m?.['conversation_id'] ?? null, ...objectOf(m?.[event]) });
    else if (typeof m?.['event'] !== 'string') this.close(nonsense());
  }
}

const nonsense = (): XinuError =>
  new XinuError('provider_error', 'the program wrote what is no message of its protocol');
