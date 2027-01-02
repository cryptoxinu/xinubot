import type { Duplex } from 'node:stream';
import {
  type ErrorCode,
  type HealthResult,
  type HelperMethod,
  type HelperParams,
  type HelperResults,
  type Json,
  type JsonObject,
  PROTOCOL_VERSION,
} from '@xinu/proto';
import { helperMethods, validateErrorBody } from '@xinu/proto/validators';
import { XinuError, errorFields } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { HelperTransport } from './transport.ts';

export type Params<M extends HelperMethod> = HelperParams[M];
export type Result<M extends HelperMethod> = HelperResults[M];

export interface Helper {
  call<M extends HelperMethod>(m: M, p: Params<M>): Promise<Result<M>>;
}

/** Bytes in one line, in both directions. */
export const MAX_LINE = 4 * 1024 * 1024;
/** Requests of Xinu Host that are open at once, the same bound as at its end. */
const MAX_OPEN = 64;
const REQUEST_FIELDS: ReadonlySet<string> = new Set(['jsonrpc', 'id', 'method', 'params']);
const CALL_MS = 10_000;
const OWNER_MS = 120_000;
/** Reading the words of a large page, in three steps of the tool, on a Mac that is busy with other things. */
const MEDIA_MS = 100_000;
/** One piece of a recording, when the model of its language has to be loaded first. */
const HEAR_MS = 26 * 60_000;
const DISK_MS = 60_000;
const COPY_MS = 2 * 60 * 60 * 1000;
const VERIFY_MS = 10 * 60 * 1000;
const GUEST_FILE_MS = 5 * 60 * 1000;
/** Messages may have to open first, and then its list is watched for the text. Less than an effect has. */
const TEXT_MS = 50_000;
/** What takes longer: calls that wait for the owner, for a disk that has to wake up, and for a file that is copied. */
const LIMITS: Partial<Record<HelperMethod, number>> = {
  ...{ 'system.local_auth': OWNER_MS, 'daemon.pairing_confirm': OWNER_MS },
  ...{ 'backup.stat': DISK_MS, 'backup.list': DISK_MS, 'backup.remove': DISK_MS },
  ...{ 'backup.put': COPY_MS, 'backup.get': COPY_MS, 'backup.place_back': DISK_MS },
  ...{ 'media.convert': MEDIA_MS, 'media.page': MEDIA_MS, 'media.text': MEDIA_MS },
  'media.hear': HEAR_MS,
  // The image is copied, opened, and its app checked file by file.
  ...{ 'system.update.verify': VERIFY_MS, 'system.update.lay': VERIFY_MS },
  ...{
    'apple.messages.send': TEXT_MS,
    'apple.messages.give': TEXT_MS,
    'apple.messages.send_ordered': TEXT_MS,
  },
  // Up to 100 MB on the way into the bot's own Mac or out of it.
  ...{ 'vm.file_get': GUEST_FILE_MS, 'vm.file_put': GUEST_FILE_MS },
  ...{ 'vm.work_get': GUEST_FILE_MS, 'vm.work_put': GUEST_FILE_MS },
};

type Handler = (params: never) => Promise<Json> | Json;
interface Waiting {
  method: HelperMethod;
  resolve(v: Json): void;
  reject(e: Error): void;
  timer: { cancel(): void };
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The numbers JSON-RPC gives to its own errors. Ours travel in `data`, whatever the number. */
const RPC = { parse: -32700, request: -32600, method: -32601, params: -32602, ours: -32000 } as const;

/** The daemon's end of the channel: JSON-RPC 2.0, one object a line, both ways (contracts, section 8). */
export class HelperClient implements Helper {
  readonly #clock: Clock;
  readonly #log: Logger;
  readonly #transport: HelperTransport;
  readonly #handlers = new Map<HelperMethod, Handler>();
  readonly #waiting = new Map<number, Waiting>();
  readonly #ready = Promise.withResolvers<void>();
  #stream: Duplex | null = null;
  #closed = false;
  #isOff: (m: HelperMethod) => boolean = () => false;
  #next = 1;
  #open = 0;
  #parts: Buffer[] = [];
  #size = 0;

  constructor(o: { transport: HelperTransport; clock: Clock; log: Logger }) {
    this.#transport = o.transport;
    this.#clock = o.clock;
    this.#log = o.log;
  }

  /** Opens the channel. The first call is `system.health`, and another version ends it. */
  async open(): Promise<HealthResult> {
    this.#transport.onClose((why) => this.#end(why));
    this.#stream = await this.#transport.open();
    this.#stream.on('data', (chunk: Buffer) => this.#read(chunk));
    const health = await this.call('system.health', { schemaVersion: PROTOCOL_VERSION });
    if (health.schemaVersion !== PROTOCOL_VERSION) {
      this.#transport.close('version');
      throw new XinuError('unsupported', 'Xinu Host and the daemon are of different versions');
    }
    return health;
  }

  get closed(): boolean {
    return this.#closed;
  }

  close(): void {
    this.#transport.close('exit');
  }

  /** What this installation does without. Xinu Host refuses it as well, and is not even asked. */
  withhold(isOff: (m: HelperMethod) => boolean): void {
    this.#isOff = isOff;
  }

  /** What answers a call from Xinu Host. One handler for each operation. */
  handle<M extends HelperMethod>(m: M, fn: (p: Params<M>) => Promise<Result<M>> | Result<M>): void {
    if (helperMethods[m].from !== 'helper') throw new XinuError('invalid_argument', `${m} is not for us`);
    if (this.#handlers.has(m)) throw new XinuError('conflict', `${m} has a handler`);
    this.#handlers.set(m, fn as unknown as Handler);
  }

  /** Every handler is there. A call that came earlier waited for this. */
  serve(): void {
    this.#ready.resolve();
  }

  async call<M extends HelperMethod>(m: M, p: Params<M>): Promise<Result<M>> {
    const { from, params, result } = helperMethods[m];
    if (from !== 'daemon') throw new XinuError('invalid_argument', `${m} is not ours to call`);
    if (this.#isOff(m))
      throw new XinuError('unsupported', 'this is not there on a computer of another person');
    if (!params(p)) throw new XinuError('invalid_argument', `${m} got a wrong argument`);
    const id = this.#next++;
    const line = Buffer.from(`${JSON.stringify({ jsonrpc: '2.0', id, method: m, params: p })}\n`);
    if (line.length > MAX_LINE) throw new XinuError('invalid_argument', `${m} got too much`);
    if (this.#stream === null || this.#closed) throw gone();
    const answer = await new Promise<Json>((resolve, reject) => {
      const ms = LIMITS[m] ?? CALL_MS;
      const timer = this.#clock.setTimer(ms, () => {
        this.#waiting.delete(id);
        reject(unanswered(m, 'timeout', `${m} got no answer`));
      });
      this.#waiting.set(id, { method: m, resolve, reject, timer });
      // A line for the vault or for a sign-in holds values, so nothing of it stays once it is written.
      this.#stream?.write(line, () => {
        if (/^(vault|cred)\./.test(m)) line.fill(0);
      });
    });
    if (!result(answer)) throw unanswered(m, 'tool_failed', `${m} got an answer of another form`);
    return answer;
  }

  #end(why: string): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#log.info('helper.closed', { why });
    for (const w of this.#waiting.values()) {
      w.timer.cancel();
      w.reject(unanswered(w.method, 'tool_failed', 'Xinu Host went away'));
    }
    this.#waiting.clear();
  }

  #read(chunk: Buffer): void {
    let rest = chunk;
    while (!this.#closed) {
      const end = rest.indexOf(10);
      const part = end < 0 ? rest : rest.subarray(0, end);
      this.#size += part.length;
      if (this.#size > MAX_LINE) {
        this.#log.info('helper.rejected', { rule: 'line_too_long' });
        this.#transport.close('rejected');
        return;
      }
      this.#parts.push(part);
      if (end < 0) return;
      const line = Buffer.concat(this.#parts);
      for (const read of this.#parts) read.fill(0);
      this.#parts = [];
      this.#size = 0;
      this.#line(line);
      line.fill(0);
      rest = rest.subarray(end + 1);
    }
  }

  #line(line: Buffer): void {
    let message: unknown;
    try {
      message = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line));
    } catch {
      this.#refuse(null, RPC.parse, 'invalid_argument', 'not JSON');
      return;
    }
    if (!isObject(message) || message['jsonrpc'] !== '2.0') {
      this.#refuse(null, RPC.request, 'invalid_argument', 'not a request');
      return;
    }
    if (message['method'] === undefined) this.#answered(message);
    else void this.#asked(message);
  }

  #answered(message: Record<string, unknown>): void {
    const { id, error, result } = message;
    const w = typeof id === 'number' ? this.#waiting.get(id) : undefined;
    // An answer after its time, or to nothing we asked, changes nothing.
    if (w === undefined || typeof id !== 'number') return;
    this.#waiting.delete(id);
    w.timer.cancel();
    if (error === undefined) return w.resolve((result ?? null) as Json);
    const data = isObject(error) ? error['data'] : undefined;
    if (!validateErrorBody(data)) return w.reject(new XinuError('tool_failed', `${w.method} failed`));
    w.reject(new XinuError(data.code, data.message, data.details));
  }

  async #asked(message: Record<string, unknown>): Promise<void> {
    const id = typeof message['id'] === 'number' || typeof message['id'] === 'string' ? message['id'] : null;
    const name = message['method'];
    const known = typeof name === 'string' && Object.hasOwn(helperMethods, name);
    const method = known ? (name as HelperMethod) : null;
    if (id === null) return this.#refuse(null, RPC.request, 'invalid_argument', 'a request needs an id');
    // A misspelt `params` would otherwise be a request without any.
    if (Object.keys(message).some((k) => !REQUEST_FIELDS.has(k)))
      return this.#refuse(id, RPC.request, 'invalid_argument', 'a request has no such field');
    if (method === null || helperMethods[method].from !== 'helper')
      return this.#refuse(id, RPC.method, 'unsupported', 'no such operation');
    const params = message['params'] ?? {};
    if (!helperMethods[method].params(params))
      return this.#refuse(id, RPC.params, 'invalid_argument', `${method} got a wrong argument`);
    if (this.#open >= MAX_OPEN) return this.#refuse(id, RPC.ours, 'conflict', 'too many requests are open');
    this.#open += 1;
    try {
      await this.#ready.promise;
      const handler = this.#handlers.get(method);
      if (handler === undefined)
        return this.#refuse(id, RPC.ours, 'unsupported', `${method} is not in this build`);
      const result = await handler(params as never);
      this.#send({ jsonrpc: '2.0', id, result });
    } catch (e) {
      this.#log.error('helper.call_failed', e, { method });
      const code = e instanceof XinuError ? e.code : 'tool_failed';
      this.#refuse(id, RPC.ours, code, errorFields(e).message ?? `${method} failed`, detailsOf(e));
    } finally {
      this.#open -= 1;
    }
  }

  #refuse(id: Json, number: number, code: ErrorCode, message: string, details?: JsonObject): void {
    const { retryable } = new XinuError(code, message);
    const data = { code, message, retryable, ...(details === undefined ? {} : { details }) };
    this.#send({ jsonrpc: '2.0', id, error: { code: number, message, data } });
  }

  #send(message: JsonObject): void {
    if (this.#closed) return;
    const line = `${JSON.stringify(message)}\n`;
    if (Buffer.byteLength(line) <= MAX_LINE) this.#stream?.write(line);
    else this.#refuse(message['id'] ?? null, RPC.ours, 'tool_failed', 'the answer is too long');
  }
}

const detailsOf = (e: unknown): JsonObject | undefined => (e instanceof XinuError ? e.details : undefined);
const gone = (): XinuError => new XinuError('tool_failed', 'Xinu Host is not there');
/** The error of a call that may have been carried out without our knowing. Nobody repeats such a one. */
const unanswered = (m: HelperMethod, code: ErrorCode, message: string): XinuError =>
  new XinuError(helperMethods[m].changes ? 'outcome_unknown' : code, message);
