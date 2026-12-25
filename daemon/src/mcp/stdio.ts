import type { JsonObject } from '@xinu/proto';
import type { Clock } from '../ports.ts';
import type { ServerChild } from '../tools/shell/runner.ts';
import {
  type Asking,
  LIST_BYTES,
  type Line,
  NotSent,
  OldServer,
  type Request,
  STOPPED,
  broken,
  parsed,
  readMessage,
} from './client.ts';
import { XinuError } from '../errors.ts';
import type { OwnKey } from './own-key.ts';

/** So long a server may take to say that it knows the present revision. One of before may stay silent instead. */
const DISCOVER_MS = 10_000;
const NEWLINE = 0x0a;

interface Pending {
  resolve: (r: JsonObject) => void;
  reject: (e: unknown) => void;
  maxBytes: number;
}

/** One message on each line of the pipes of a child. It ends the child that floods it or answers with nonsense. */
export class StdioLine implements Line {
  readonly listens = true;
  onNotice?: (method: string) => void;
  /** Settles when nothing more can come: null for an orderly end, else what was wrong with it. */
  readonly over: Promise<XinuError | null>;
  readonly #child: ServerChild;
  readonly #clock: Clock;
  readonly #key: OwnKey | undefined;
  readonly #pending = new Map<number, Pending>();
  readonly #over = Promise.withResolvers<XinuError | null>();
  #parts: Buffer[] = [];
  /** Bytes since the last message that made sense. */
  #bytes = 0;
  #id = 0;
  #isOpen = true;

  /** `key`: what the server got of the owner, which it is not to say back. */
  constructor(child: ServerChild, clock: Clock, key?: OwnKey) {
    [this.#child, this.#clock, this.#key] = [child, clock, key];
    this.over = this.#over.promise;
    child.stdout.on('data', (part: Buffer) => this.#take(part));
    // Its words there are for whoever writes it. They can hold secrets, so nobody keeps them.
    child.stderr.resume();
    child.stdout.on('close', () => this.#end(null));
    const ended = (): void => this.#end(null);
    child.exited.then(ended, ended);
  }

  ask(
    r: Request,
    version: string,
    { signal, timeoutMs, maxBytes = LIST_BYTES }: Asking,
  ): Promise<JsonObject> {
    void version;
    if (signal.aborted) return Promise.reject(new NotSent('tool_failed', 'stopped before it began', STOPPED));
    const id = ++this.#id;
    const isFirst = r.method === 'server/discover';
    const ms = isFirst ? Math.min(DISCOVER_MS, timeoutMs / 2) : timeoutMs;
    const { promise, resolve, reject } = Promise.withResolvers<JsonObject>();
    if (!this.#write({ jsonrpc: '2.0', id, method: r.method, params: r.params }))
      return Promise.reject(new NotSent('tool_failed', 'the server has ended', UNREACHABLE));
    this.#pending.set(id, { resolve, reject, maxBytes });
    const leave = (e: Error): void => {
      this.#write({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id } });
      reject(e);
    };
    const late = (): void =>
      leave(isFirst ? new OldServer() : new XinuError('timeout', 'the server took too long'));
    const timer = Number.isFinite(ms) ? this.#clock.setTimer(ms, late) : null;
    const cancel = (): void => leave(new XinuError('tool_failed', 'stopped', STOPPED));
    signal.addEventListener('abort', cancel, { once: true });
    return promise.finally(() => {
      this.#pending.delete(id);
      timer?.cancel();
      signal.removeEventListener('abort', cancel);
    });
  }

  notify(method: string, params: JsonObject): Promise<void> {
    this.#write({ jsonrpc: '2.0', method, params });
    return Promise.resolve();
  }

  #write(message: JsonObject): boolean {
    if (!this.#isOpen || !this.#child.stdin.writable) return false;
    this.#child.stdin.write(`${JSON.stringify(message)}\n`);
    return true;
  }

  /** Whose answer it is stands inside it, so the longest that anybody waits for is let in. */
  #most(): number {
    return Math.max(LIST_BYTES, ...[...this.#pending.values()].map((p) => p.maxBytes));
  }
  #take(part: Buffer): void {
    if (!this.#isOpen) return;
    this.#bytes += part.byteLength;
    if (this.#bytes > this.#most()) return this.#end(broken());
    let from = 0;
    for (let at = part.indexOf(NEWLINE); at >= 0; at = part.indexOf(NEWLINE, from)) {
      this.#parts.push(part.subarray(from, at));
      from = at + 1;
      const line = Buffer.concat(this.#parts).toString('utf8').trim();
      this.#parts = [];
      try {
        this.#line(line);
      } catch {
        return this.#end(broken());
      }
    }
    if (from < part.byteLength) this.#parts.push(part.subarray(from));
  }

  /** Some libraries greet on the wrong pipe. A line that is no object is passed over, and counts as part of a flood. */
  #line(line: string): void {
    if (!line.startsWith('{')) return;
    const raw = parsed(line, this.#key) as JsonObject;
    const m = readMessage(raw);
    if (m === null) return this.#refuse(raw);
    if ('notice' in m) return this.onNotice?.(m.notice);
    const asked = this.#pending.get(m.id);
    // An answer that nobody waits for any more is no fault, and is no excuse for a flood either.
    if (asked === undefined) return;
    this.#bytes = 0;
    if (m.error !== undefined) asked.reject(m.error);
    else asked.resolve(m.result ?? {});
  }

  /** Servers of before may ask whether anybody is there. Whatever else one asks, it gets no. */
  #refuse({ id = null, method }: JsonObject): void {
    this.#write(
      method === 'ping'
        ? { jsonrpc: '2.0', id, result: {} }
        : { jsonrpc: '2.0', id, error: { code: -32601, message: 'not supported' } },
    );
  }

  #end(why: XinuError | null): void {
    if (!this.#isOpen) return;
    this.#isOpen = false;
    this.#parts = [];
    const e = why ?? new XinuError('tool_failed', 'the server ended while it worked', UNREACHABLE);
    for (const p of this.#pending.values()) p.reject(e);
    this.#pending.clear();
    this.#over.resolve(why);
    if (why !== null) void this.#child.kill();
  }
}
const UNREACHABLE = { reason: 'server_unreachable' };
