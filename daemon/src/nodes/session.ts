import {
  type ErrorCode,
  type HelperMethod,
  type HelperParams,
  type HelperResults,
  type Json,
  type JsonObject,
} from '@xinu/proto';
import { helperMethods, validateErrorBody } from '@xinu/proto/validators';
import { XinuError, errorFields } from '../errors.ts';
import type { NodeSocket } from '../gateway/ports.ts';
import { CLOSE } from '../gateway/stream.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';

/** Bytes in one message, in both directions, as in one line of Xinu Host. */
const MOST = 4 * 1024 * 1024;
const CALL_MS = 10_000;
/** A search goes through the text of many files. */
const FIND_MS = 30_000;
const LIMITS: Partial<Record<HelperMethod, number>> = {
  // The program of the house starts, and macOS may ask for the local network the first time.
  'node.house_start': 20_000,
  ...{ 'node.file_find': FIND_MS, 'node.file_read': FIND_MS },
  // A program starts for it, a long text is typed letter by letter, and the end of a command is waited for there.
  ...{ 'node.desk_lend': 20_000, 'node.desk_launch': 20_000, 'node.desk_act': FIND_MS },
  'node.shell_look': 20_000,
};
/** So long has a Mac to say who it is once its line is open. */
const HELLO_MS = 10_000;

export type Asked = Extract<
  HelperMethod,
  | 'node.hello'
  | 'node.house_said'
  | 'node.house_ended'
  | 'node.house_moved'
  | 'node.desk_frame'
  | 'node.desk_held'
  | 'node.desk_over'
>;
/** What such a Mac may say. There is no other word of it that does anything. */
export type Heard = { [M in Asked]: (p: HelperParams[M]) => HelperResults[M] | Promise<HelperResults[M]> };
const isAsked = (name: unknown): name is Asked =>
  typeof name === 'string' &&
  Object.hasOwn(helperMethods, name) &&
  helperMethods[name as HelperMethod].from === 'node';

interface Waiting {
  method: HelperMethod;
  resolve(v: Json): void;
  reject(e: Error): void;
  done(): void;
}
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const RPC = { parse: -32700, request: -32600, method: -32601, params: -32602, ours: -32000 } as const;

export const offline = (): XinuError => new XinuError('node_offline', 'that Mac is not connected now');
/** The error of a call that may have been carried out without our knowing. Nobody repeats such a one. */
const unanswered = (m: HelperMethod, code: ErrorCode, message: string): XinuError =>
  new XinuError(helperMethods[m].changes ? 'outcome_unknown' : code, message);

/**
 * The line to one further Mac: JSON-RPC 2.0, one object a message, both ways. What waits when it ends fails, and nothing
 * that was not sent is sent later.
 */
export class NodeSession {
  readonly deviceId: string;
  readonly #socket: NodeSocket;
  readonly #clock: Clock;
  readonly #log: Logger;
  readonly #heard: Heard;
  readonly #onEnd: () => void;
  readonly #waiting = new Map<number, Waiting>();
  readonly #hello: { cancel(): void };
  #next = 1;
  #hasEnded = false;
  #isKnown = false;

  constructor(o: {
    deviceId: string;
    socket: NodeSocket;
    clock: Clock;
    log: Logger;
    heard: Heard;
    /** Once, however it ended. */
    onEnd: () => void;
  }) {
    this.deviceId = o.deviceId;
    this.#socket = o.socket;
    this.#clock = o.clock;
    this.#log = o.log;
    this.#heard = o.heard;
    this.#onEnd = o.onEnd;
    this.#hello = o.clock.setTimer(HELLO_MS, () => this.end(CLOSE.refused));
    o.socket.onMessage((text) => this.#message(text));
    o.socket.onClose(() => this.end());
  }

  /** `signal`: whoever asked waits no longer. What the Mac still does of it changes nothing here. */
  async call<M extends HelperMethod>(
    m: M,
    p: HelperParams[M],
    { signal }: { signal?: AbortSignal } = {},
  ): Promise<HelperResults[M]> {
    const { from, params, result } = helperMethods[m];
    if (from !== 'daemon' || !m.startsWith('node.'))
      throw new XinuError('invalid_argument', `${m} is not asked of a further Mac`);
    if (!params(p)) throw new XinuError('invalid_argument', `${m} got a wrong argument`);
    if (this.#hasEnded) throw offline();
    signal?.throwIfAborted();
    const id = this.#next++;
    const answer = await new Promise<Json>((resolve, reject) => {
      const fail = (e: Error): void => {
        this.#waiting.get(id)?.done();
        reject(e);
      };
      const timer = this.#clock.setTimer(LIMITS[m] ?? CALL_MS, () =>
        fail(unanswered(m, 'timeout', `${m} got no answer`)),
      );
      const stopped = (): void => fail(unanswered(m, 'timeout', `nobody waits for ${m} any more`));
      signal?.addEventListener('abort', stopped, { once: true });
      const done = (): void => {
        this.#waiting.delete(id);
        timer.cancel();
        signal?.removeEventListener('abort', stopped);
      };
      this.#waiting.set(id, { method: m, resolve, reject, done });
      this.#send({ jsonrpc: '2.0', id, method: m, params: p as unknown as Json });
    });
    if (!result(answer)) throw unanswered(m, 'tool_failed', `${m} got an answer of another form`);
    return answer;
  }

  /** Without an answer: a line of the house, of which the house has answers of its own. */
  tell(m: 'node.house_say', p: HelperParams['node.house_say']): void {
    if (!helperMethods[m].params(p)) throw new XinuError('invalid_argument', `${m} got a wrong argument`);
    this.#send({ jsonrpc: '2.0', method: m, params: p as unknown as Json });
  }

  end(code?: number): void {
    if (this.#hasEnded) return;
    this.#hasEnded = true;
    this.#hello.cancel();
    if (code !== undefined) this.#socket.close(code);
    for (const w of [...this.#waiting.values()]) {
      w.done();
      w.reject(
        helperMethods[w.method].changes
          ? unanswered(w.method, 'node_offline', 'that Mac went away')
          : offline(),
      );
    }
    this.#onEnd();
  }

  #message(text: string): void {
    if (this.#hasEnded) return;
    if (Buffer.byteLength(text) > MOST) {
      this.#log.info('node.rejected', { rule: 'message_too_long' });
      return this.end(CLOSE.refused);
    }
    let m: unknown;
    try {
      m = JSON.parse(text);
    } catch {
      return this.#refuse(null, RPC.parse, 'invalid_argument', 'not JSON');
    }
    if (!isObject(m) || m['jsonrpc'] !== '2.0')
      return this.#refuse(null, RPC.request, 'invalid_argument', 'not a request');
    if (m['method'] === undefined) this.#answered(m);
    else void this.#said(m);
  }

  #answered({ id, error, result }: Record<string, unknown>): void {
    const w = typeof id === 'number' ? this.#waiting.get(id) : undefined;
    // An answer after its time, or to nothing we asked, changes nothing.
    if (w === undefined) return;
    w.done();
    if (error === undefined) return w.resolve((result ?? null) as Json);
    const data = isObject(error) ? error['data'] : undefined;
    // The words of another Mac are not shown as ours: the code says what it is.
    const code = validateErrorBody(data) ? data.code : 'tool_failed';
    w.reject(new XinuError(code, `that Mac did not do ${w.method}`));
  }

  async #said(m: Record<string, unknown>): Promise<void> {
    const name = m['method'];
    const id = typeof m['id'] === 'number' || typeof m['id'] === 'string' ? m['id'] : null;
    if (!isAsked(name)) return this.#refuse(id, RPC.method, 'unsupported', 'no such operation');
    const params = m['params'] ?? {};
    if (!helperMethods[name].params(params))
      return this.#refuse(id, RPC.params, 'invalid_argument', `${name} got a wrong argument`);
    if (name !== 'node.hello' && !this.#isKnown)
      return this.#refuse(id, RPC.ours, 'conflict', 'the first word is node.hello');
    try {
      const heard = (this.#heard[name] as unknown as (p: never) => Json | Promise<Json>)(params as never);
      const result = heard instanceof Promise ? await heard : heard;
      if (name === 'node.hello') {
        this.#isKnown = true;
        this.#hello.cancel();
      }
      if (id !== null) this.#send({ jsonrpc: '2.0', id, result });
    } catch (e) {
      this.#log.error('node.failed', e, { method: name });
      const code = e instanceof XinuError ? e.code : 'tool_failed';
      this.#refuse(id, RPC.ours, code, errorFields(e).message ?? `${name} failed`);
    }
  }

  #refuse(id: Json, number: number, code: ErrorCode, message: string): void {
    const { retryable } = new XinuError(code, message);
    this.#send({ jsonrpc: '2.0', id, error: { code: number, message, data: { code, message, retryable } } });
  }

  #send(message: JsonObject): void {
    if (this.#hasEnded) return;
    this.#socket.send(JSON.stringify(message));
  }
}
