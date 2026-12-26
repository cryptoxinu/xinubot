/**
 * The line to OpenAI's own program (`codex app-server`): one JSON object on each line of its pipes, in the form of
 * JSON-RPC without its version field. What it asks of us is handed over with its id; what it tells is handed over as it
 * comes. A program that floods the line or writes what is no message is given up.
 */
import type { Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { ServerChild } from '../../tools/shell/runner.ts';

/** Its longest message is the list of its models or the end of a long turn. */
export const MOST_LINE_BYTES = 32 * 1024 * 1024;
const ASK_MS = 30_000;
const NEWLINE = 0x0a;

/** An answer of the program that is an error of its own. */
export class Refused extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = 'Refused';
    this.code = code;
  }
}

export interface Heard {
  /** What it tells, in its order. */
  onNotice(method: string, params: JsonObject): void;
  /** What it asks. The answer goes back by `answer` or `refuse`. */
  onRequest(id: Json, method: string, params: JsonObject): void;
}

export const objectOf = (v: unknown): JsonObject | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as JsonObject) : null;

/** A name that the program gave, to be compared or put in a log. Anything but a text stays visible as what it is. */
export const wordOf = (v: Json | undefined): string =>
  typeof v === 'string' ? v : JSON.stringify(v ?? null);

export class AppServerLine {
  /** Settles when nothing more can come. Null: it ended by itself or was ended. */
  readonly over: Promise<XinuError | null>;
  readonly #over = Promise.withResolvers<XinuError | null>();
  readonly #child: Pick<ServerChild, 'stdin' | 'stdout' | 'stderr' | 'exited'>;
  readonly #clock: Clock;
  readonly #heard: Heard;
  readonly #pending = new Map<number, { resolve: (r: JsonObject) => void; reject: (e: Error) => void }>();
  #parts: Buffer[] = [];
  #bytes = 0;
  #id = 0;
  #isOpen = true;

  constructor(
    child: Pick<ServerChild, 'stdin' | 'stdout' | 'stderr' | 'exited'>,
    clock: Clock,
    heard: Heard,
  ) {
    [this.#child, this.#clock, this.#heard] = [child, clock, heard];
    this.over = this.#over.promise;
    child.stdout.on('data', (part: Buffer) => this.#take(part));
    // Its log there can hold words of the owner, so nobody keeps it.
    child.stderr.resume();
    const ended = (): void => this.close();
    child.stdout.on('close', ended);
    child.exited.then(ended, ended);
  }

  /** Throws `Refused` for an error of the program's own, and a `XinuError` when no answer came. */
  ask(method: string, params?: JsonObject, timeoutMs = ASK_MS): Promise<JsonObject> {
    const id = ++this.#id;
    const { promise, resolve, reject } = Promise.withResolvers<JsonObject>();
    // Noted before it is asked: an answer can come within the writing itself.
    this.#pending.set(id, { resolve, reject });
    const timer = this.#clock.setTimer(timeoutMs, () =>
      reject(new XinuError('timeout', `the program did not answer ${method}`)),
    );
    if (!this.#write({ method, id, ...(params === undefined ? {} : { params }) })) reject(gone());
    return promise.finally(() => {
      this.#pending.delete(id);
      timer.cancel();
    });
  }
  tell(method: string): void {
    this.#write({ method });
  }
  answer(id: Json, result: JsonObject): void {
    this.#write({ id, result });
  }
  refuse(id: Json): void {
    this.#write({ id, error: { code: -32601, message: 'not supported' } });
  }

  get isOpen(): boolean {
    return this.#isOpen;
  }

  close(why: XinuError | null = null): void {
    if (!this.#isOpen) return;
    this.#isOpen = false;
    this.#parts = [];
    for (const p of this.#pending.values()) p.reject(why ?? gone());
    this.#pending.clear();
    this.#over.resolve(why);
  }

  #write(message: JsonObject): boolean {
    if (!this.#isOpen || !this.#child.stdin.writable) return false;
    this.#child.stdin.write(`${JSON.stringify(message)}\n`);
    return true;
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
    if (m === null) return this.close(nonsense());
    const { id, method } = m;
    if (typeof method === 'string') {
      const params = objectOf(m['params']) ?? {};
      return id === undefined
        ? this.#heard.onNotice(method, params)
        : this.#heard.onRequest(id, method, params);
    }
    // An answer that nobody waits for any more is no fault.
    const asked = typeof id === 'number' ? this.#pending.get(id) : undefined;
    if (asked === undefined) return;
    const error = objectOf(m['error']);
    if (error === null) return asked.resolve(objectOf(m['result']) ?? {});
    const { code, message } = error;
    asked.reject(
      new Refused(typeof code === 'number' ? code : 0, typeof message === 'string' ? message : 'it refused'),
    );
  }
}

const gone = (): XinuError => new XinuError('provider_error', 'the program has ended');
const nonsense = (): XinuError =>
  new XinuError('provider_error', 'the program wrote what is no message of its protocol');
