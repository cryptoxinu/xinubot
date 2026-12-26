import type { IncomingHttpHeaders } from 'node:http';
import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Http } from '../web/http.ts';
import {
  type Answered,
  type Asking,
  LIST_BYTES,
  type Line,
  MODERN,
  NO_ERA,
  NotSent,
  OldServer,
  type Request,
  broken,
  parsed,
  readMessage,
} from './client.ts';
import type { OwnKey } from './own-key.ts';
import { originOf, type RemoteServer } from './config.ts';

/** The server wants to know who asks, or wants more than this sign-in may do. */
export class Challenge extends XinuError {
  readonly reason: 'expired' | 'more_access_needed';
  /** The address of the metadata that it names, and the scopes that it wants. Both are claims. */
  readonly metadata: string | null;
  readonly scopes: string[];
  constructor(reason: Challenge['reason'], header: string) {
    super(
      'tool_failed',
      reason === 'expired' ? 'the server wants a sign-in' : 'the server wants more access',
      {
        reason,
      },
    );
    this.reason = reason;
    const params = challengeOf(header);
    this.metadata = params['resource_metadata'] ?? null;
    this.scopes = (params['scope'] ?? '')
      .split(' ')
      .filter((s) => s !== '' && s.length <= 256)
      .slice(0, 50);
  }
}

/**
 * The server knows this conversation no more. By custom it took nothing of what was asked, but nobody can prove it, so
 * only what changes nothing is asked again in a new one.
 */
export class Forgotten extends XinuError {}
/** The answer leads to another address, where nobody follows. What the server did before that it does not say. */
export class Elsewhere extends XinuError {
  /** Whose address it is. Null: no address that can be read, or another place at the same host. */
  readonly host: string | null;
  constructor(to: URL | null, from: URL, key?: OwnKey) {
    super('policy_blocked', 'the server sends its visitors elsewhere, and nobody follows there', {
      reason: 'redirect',
    });
    this.host = to === null || to.host === from.host || key?.isIn(to.host) === true ? null : to.host;
  }
}

export interface RemoteParts {
  http: Http;
  server: string;
  definition: RemoteServer;
  /** Of the definition, with its secrets in it. It goes into no message and no log. */
  address: string;
  /** The values of the headers that are secret, by name. */
  secrets: Record<string, string>;
  /** Null for a server without a sign-in. Asked before each request, so that a renewed one is used. */
  token: (() => Promise<string>) | null;
  /** What the server got of the owner, which it is not to say back. */
  key?: OwnKey;
  runId?: string;
  /** The name of the conversation that a server of before has given. */
  session?: string | null;
}

const MAX_REDIRECTS = 3;

/** Streamable HTTP: one POST for each message, to one origin, through the one guarded way out (rule 14). */
export class RemoteLine implements Line {
  /** An open question would hold a connection to every server, day and night. The list is read again instead. */
  readonly listens = false;
  onNotice?: (method: string) => void;
  readonly #p: RemoteParts;
  readonly #origin: string;
  #id = 0;
  /** Of a server of before: it names each conversation, and wants the name back. */
  #session: string | null;

  constructor(p: RemoteParts) {
    this.#p = p;
    this.#origin = originOf(p.definition);
    this.#session = p.session ?? null;
  }
  get session(): string | null {
    return this.#session;
  }

  async ask(r: Request, version: string, o: Asking): Promise<JsonObject> {
    const id = ++this.#id;
    let answer: Answered | null = null;
    const got = await this.#post(
      { jsonrpc: '2.0', id, method: r.method, params: r.params },
      r,
      version,
      o,
      (m) => {
        if (m === null) return true;
        if ('notice' in m) this.onNotice?.(m.notice);
        else if (m.id === id || m.id === -1) answer = m;
        return answer === null;
      },
    );
    const said = answer as Answered | null;
    if (r.method === 'initialize') {
      const session = got.headers['mcp-session-id'];
      if (typeof session === 'string' && /^[\x21-\x7e]{1,512}$/.test(session)) this.#session = session;
    }
    if (said?.error !== undefined) throw said.error;
    if (got.status === 404 && this.#session !== null) {
      this.#session = null;
      throw new Forgotten('conflict', 'the server has forgotten this conversation');
    }
    if (got.status < 200 || got.status > 299) {
      if (r.method === 'server/discover' && got.status >= 400 && got.status < 500 && !NO_ERA.has(got.status))
        throw new OldServer();
      if (got.status === 429)
        throw new NotSent('tool_failed', 'the server takes no more questions for now', { reason: 'busy' });
      throw new XinuError('tool_failed', `the server answered with the status ${got.status}`, {
        reason: 'server_unreachable',
        status: got.status,
      });
    }
    if (said?.result === undefined) throw broken();
    return said.result;
  }

  async notify(method: string, params: JsonObject, version: string): Promise<void> {
    const o = { signal: new AbortController().signal, timeoutMs: 20_000 };
    await this.#post({ jsonrpc: '2.0', method, params }, { method, params }, version, o, () => false);
  }

  async #post(
    message: JsonObject,
    r: Request,
    version: string,
    o: Asking,
    on: (m: ReturnType<typeof readMessage>) => boolean,
  ): Promise<{ status: number; headers: IncomingHttpHeaders }> {
    const { http, address, server, runId } = this.#p;
    const headers = await this.#headers(r, version);
    let url = new URL(address);
    const asked = new Set<string>();
    for (;;) {
      asked.add(url.href);
      let stands = false;
      const reader = new BodyReader(on, this.#p.key);
      try {
        const got = await http.ask({
          ...{ url, method: 'POST', headers, body: JSON.stringify(message), signal: o.signal },
          ...{ totalMs: o.timeoutMs, maxBytes: o.maxBytes ?? LIST_BYTES },
          asker: { credentialId: `mcp:${server}`, ...(runId === undefined ? {} : { runId }) },
          onLine: () => (stands = true),
          wants: (status, h) => {
            reader.isStream = /^text\/event-stream\b/i.test(h['content-type'] ?? '');
            return status !== 202 && status !== 204 && status !== 401 && !(status >= 300 && status < 400);
          },
          read: (part) => reader.take(part),
        });
        const { status, headers: h } = got;
        const asks = String(h['www-authenticate'] ?? '');
        if (status === 401) throw new Challenge('expired', asks);
        if (status === 403 && /\binsufficient_scope\b/.test(asks))
          throw new Challenge('more_access_needed', asks);
        if (status >= 300 && status < 400) {
          url = this.#sameOrigin(h.location, url, status, asked);
          continue;
        }
        reader.end(status);
        return got;
      } catch (e) {
        if (stands || e instanceof NotSent || !(e instanceof XinuError)) throw e;
        const details = { ...e.details, reason: e.details?.['reason'] ?? 'server_unreachable' };
        // An address before this one has got all of the question, and nobody knows what was done with it there.
        if (asked.size > 1) throw new XinuError('tool_failed', e.message, details);
        // Nothing of the question has left this Mac.
        throw new NotSent(e.code, e.message, details);
      }
    }
  }

  /**
   * Only where the method and the body stay as they are, and only on the origin that the owner has signed. An address that
   * is not named, or that has had this question, does not get it again: it may have done what was asked.
   */
  #sameOrigin(location: string | undefined, from: URL, status: number, asked: ReadonlySet<string>): URL {
    const to = location === undefined ? null : URL.parse(location, from);
    if (to !== null) to.hash = '';
    const isSame = to?.origin === this.#origin && (status === 307 || status === 308);
    if (to === null || !isSame || asked.has(to.href) || asked.size > MAX_REDIRECTS)
      throw new Elsewhere(to, from, this.#p.key);
    return to;
  }

  async #headers(r: Request, version: string): Promise<Record<string, string>> {
    const { definition, secrets, token } = this.#p;
    const isModern = version === MODERN;
    const target = r.params['name'] ?? r.params['uri'];
    const own = { ...definition.headers, ...secrets };
    const bearer = token === null ? null : headerValue(await token());
    if (bearer !== null) this.#p.key?.add(bearer);
    return {
      ...Object.fromEntries(Object.entries(own).map(([k, v]) => [k.toLowerCase(), v])),
      ...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }),
      ...{ 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      ...(r.method === 'initialize' ? {} : { 'mcp-protocol-version': version }),
      ...(isModern ? { 'mcp-method': r.method } : {}),
      ...(isModern && typeof target === 'string' ? { 'mcp-name': encoded(target) } : {}),
      ...(isModern
        ? Object.fromEntries(Object.entries(r.headers ?? {}).map(([k, v]) => [`mcp-param-${k}`, encoded(v)]))
        : {}),
      ...(this.#session === null || r.method === 'initialize' ? {} : { 'mcp-session-id': this.#session }),
    };
  }
}

/** What cannot stand in a header as it is, in the form that the protocol gives it. */
export const encoded = (v: string): string =>
  /^[\x21-\x7e](?:[\t\x20-\x7e]*[\x21-\x7e])?$/.test(v) && !/^=\?base64\?.*\?=$/.test(v)
    ? v
    : `=?base64?${Buffer.from(v).toString('base64')}?=`;
function headerValue(v: string): string {
  if (!/^[\x21-\x7e]+$/.test(v))
    throw new XinuError('tool_failed', 'the sign-in is not in a form that can be sent');
  return v;
}

/** The parameters of a `WWW-Authenticate` header, those of its Bearer part. */
function challengeOf(header: string): Record<string, string> {
  const bearer = /\bbearer\s+(.*)$/is.exec(header)?.[1] ?? '';
  return Object.fromEntries(
    [...bearer.matchAll(/([a-z_]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,"]+))/gi)].map((m) => [
      (m[1] ?? '').toLowerCase(),
      (m[2] ?? m[3] ?? '').replaceAll(/\\(.)/g, '$1'),
    ]),
  );
}

/** One JSON text, or a stream of events of which each holds a message. It stops at the answer. */
class BodyReader {
  isStream = false;
  readonly #on: (m: ReturnType<typeof readMessage>) => boolean;
  readonly #decoder = new TextDecoder();
  readonly #parts: string[] = [];
  /** The data of the event that is being read, and the line that is not whole yet. */
  #data: string[] = [];
  #rest = '';
  #isDone = false;

  readonly #key: OwnKey | undefined;

  constructor(on: (m: ReturnType<typeof readMessage>) => boolean, key?: OwnKey) {
    [this.#on, this.#key] = [on, key];
  }

  /** False when no more is needed. */
  take(part: Buffer): boolean {
    const text = this.#decoder.decode(part, { stream: true });
    if (!this.isStream) {
      this.#parts.push(text);
      return true;
    }
    // Only what is new is looked through, for a line can be as long as a whole answer.
    const [first = '', ...more] = text.split('\n');
    if (more.length === 0) {
      this.#rest += first;
      return true;
    }
    const lines = [this.#rest + first, ...more];
    this.#rest = lines.pop() ?? '';
    for (const line of lines) {
      this.#line(line.endsWith('\r') ? line.slice(0, -1) : line);
      if (this.#isDone) return false;
    }
    return true;
  }

  #line(line: string): void {
    if (line !== '') {
      if (line.startsWith('data:')) this.#data.push(line.slice(line.startsWith('data: ') ? 6 : 5));
      return;
    }
    const data = this.#data.join('\n');
    this.#data = [];
    if (data !== '') this.#isDone = !this.#on(readMessage(parsed(data, this.#key)));
  }

  /** After the last byte. The body of a refusal can be anything; that of an answer is a message. */
  end(status: number): void {
    if (this.isStream) return;
    const text = this.#parts.join('');
    if (text === '') return;
    try {
      this.#on(readMessage(parsed(text, this.#key)));
    } catch (e) {
      if (status >= 200 && status < 300 && status !== 202) throw e;
    }
  }
}
