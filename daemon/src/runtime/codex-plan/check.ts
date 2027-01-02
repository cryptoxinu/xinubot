/**
 * The look at what the program really offers a model. The program has no question for it, so it is asked the only way
 * that cannot be answered with a promise: for one short talk of fixed words it is given a model of ours, on this Mac, and
 * that model reads the request which the program builds. The same process, the same model name and the same tools then
 * begin the real talk. Two rounds, as a tool could be added after the first answer. Nothing of the owner is in it: the
 * words are fixed, and the names of our tools are no secret.
 */
import { randomBytes } from 'node:crypto';
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { promisify } from 'node:util';
import { gunzip, zstdDecompress } from 'node:zlib';
import type { Json, JsonObject } from '@xinu/proto';
import { objectOf } from './rpc.ts';

const MOST_BYTES = 16 * 1024 * 1024;
export const CHECK_WORDS = 'This is a test of the tool list.';

/** Under this name the program puts the client's tools together for its newer models. A call comes back without it. */
const ROOF = 'functions';

/** Every name in a request under which a model could call something, whatever its kind. */
export function offeredIn(body: JsonObject): string[] {
  const input = Array.isArray(body['input']) ? body['input'] : [];
  // Newer models get their list as an entry of the talk instead of a field of its own.
  const lists = [body['tools'], ...input.map((i) => objectOf(i)?.['tools'])];
  return lists
    .flatMap((l) => (Array.isArray(l) ? l : []))
    .flatMap((t) => underRoof(t) ?? [t])
    .flatMap((t) => namesOf(t));
}
/** What lies directly under that roof. A roof within it, or one of another name, keeps its name and so is a stranger. */
function underRoof(tool: Json): Json[] | null {
  const t = objectOf(tool);
  return t?.['type'] === 'namespace' && t['name'] === ROOF && Array.isArray(t['tools']) ? t['tools'] : null;
}
function namesOf(tool: Json, within = ''): string[] {
  const t = objectOf(tool);
  if (t === null) return ['?'];
  const name = typeof t['name'] === 'string' ? t['name'] : null;
  if (t['type'] === 'function' && name !== null) return [`${within}${name}`];
  if (t['type'] === 'namespace' && Array.isArray(t['tools']))
    return [`${within}${name ?? '?'}.`, ...t['tools'].flatMap((x) => namesOf(x, `${within}${name ?? '?'}.`))];
  // A tool that the vendor runs has a kind and no name.
  return [`${within}${typeof t['type'] === 'string' ? t['type'] : '?'}:${name ?? ''}`];
}

/** What the program did at our stand-in. */
export interface Seen {
  /** The names in each request, in their order. */
  rounds: string[][];
  /** It sent a sign-in to a place that must never get one. */
  hadSignIn: boolean;
}

/** One stand-in for one start of the program. It answers under an address that nobody else knows. */
export class CheckModel {
  readonly url: string;
  readonly port: number;
  readonly #server: Server;
  readonly #sockets = new Set<Socket>();
  #seen: Seen = { rounds: [], hadSignIn: false };
  #calls: string | null = null;

  private constructor(server: Server, path: string) {
    this.#server = server;
    this.port = (server.address() as AddressInfo).port;
    this.url = `http://127.0.0.1:${this.port}${path}`;
    server.on('connection', (s) => {
      this.#sockets.add(s);
      s.on('close', () => this.#sockets.delete(s));
    });
    server.on('request', (q, a) => {
      void this.#answer(q, a, path).catch(() => a.destroy());
    });
  }

  static async open(): Promise<CheckModel> {
    const server = createServer();
    const up = Promise.withResolvers<void>();
    server.once('error', up.reject);
    server.listen(0, '127.0.0.1', () => up.resolve());
    await up.promise;
    return new CheckModel(server, `/${randomBytes(24).toString('base64url')}/v1`);
  }

  /** Begins afresh. `calls`: the tool of ours that it uses in the first round; null when there is none to use. */
  begin(calls: string | null): void {
    this.#seen = { rounds: [], hadSignIn: false };
    this.#calls = calls;
  }
  get seen(): Seen {
    return this.#seen;
  }
  close(): void {
    this.#server.close();
    for (const s of this.#sockets) s.destroy();
  }

  async #answer(q: IncomingMessage, a: ServerResponse, path: string): Promise<void> {
    if (q.method !== 'POST' || q.url !== `${path}/responses`) return void a.writeHead(404).end();
    if (q.headers.authorization !== undefined || q.headers['chatgpt-account-id'] !== undefined)
      this.#seen.hadSignIn = true;
    const body = await bodyOf(q);
    // What cannot be read cannot be vouched for.
    this.#seen.rounds.push(body === null ? ['?'] : offeredIn(body));
    const round = this.#seen.rounds.length;
    a.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const e of eventsOf(round, round === 1 ? this.#calls : null))
      a.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    a.end();
  }
}

async function bodyOf(q: IncomingMessage): Promise<JsonObject | null> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of q as AsyncIterable<Buffer>) {
    bytes += chunk.byteLength;
    if (bytes > MOST_BYTES) return null;
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks);
  const how = q.headers['content-encoding'];
  const limit = { maxOutputLength: MOST_BYTES };
  try {
    const plain =
      how === 'zstd'
        ? await promisify(zstdDecompress)(raw, limit)
        : how === 'gzip'
          ? await promisify(gunzip)(raw, limit)
          : raw;
    return objectOf(JSON.parse(plain.toString('utf8')));
  } catch {
    return null;
  }
}

/** One answer in the vendor's published stream format: a call of one tool, or two words. */
function eventsOf(round: number, calls: string | null): ({ type: string } & JsonObject)[] {
  const id = `resp_${round}`;
  const item: JsonObject =
    calls === null
      ? {
          ...{ type: 'message', role: 'assistant', id: `msg_${round}` },
          content: [{ type: 'output_text', text: 'All right.' }],
        }
      : { type: 'function_call', id: `fc_${round}`, call_id: `call_${round}`, name: calls, arguments: '{}' };
  const usage = {
    ...{ input_tokens: 1, input_tokens_details: { cached_tokens: 0 } },
    ...{ output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 2 },
  };
  return [
    { type: 'response.created', response: { id } },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id, usage } },
  ];
}
