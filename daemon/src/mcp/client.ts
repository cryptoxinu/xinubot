import type { Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { OwnKey } from './own-key.ts';
import { READ_BYTES } from './results.ts';
import { MAX_TOOLS } from './tools.ts';

/**
 * The part of the Model Context Protocol that a client needs: finding out which revision a server speaks, its lists, and
 * calls. It knows nothing of connections; a `Line` carries its messages. Written from the published specification.
 */
export const MODERN = '2026-07-28';
/** The last revision that began with a handshake. */
export const LEGACY = '2025-11-25';
/** Older ones whose handshake and messages are the same to us. */
const KNOWN_LEGACY = new Set([LEGACY, '2025-06-18', '2025-03-26']);
const META = 'io.modelcontextprotocol/';
const CLIENT = { name: 'xinu-bot', version: '1' };
const MAX_PAGES = 50;
/** All pages of one list together, and whatever else is neither a call nor a file (rule 20). */
export const LIST_BYTES = 4_000_000;
/** What a server publishes. Of tools it is their own limit. */
const MAX_PUBLISHED = 1000;
/**
 * So many commas, colons and brackets outside of texts. Each brings a value, a name or a list, and those take a hundred
 * times the room and the time of their letters. An answer of whole sentences has a few of them.
 */
const MAX_SIGNS = 200_000;

export const CODES = {
  methodNotFound: -32601,
  invalidParams: -32602,
  headerMismatch: -32020,
  missingCapability: -32021,
  unsupportedVersion: -32022,
} as const;
/** Statuses that say something about this moment or about who asks, and not about what kind of server it is. */
const NO_ERA: ReadonlySet<number> = new Set([401, 403, 407, 408, 429]);
const MODERN_CODES = new Set<number>([
  ...[CODES.headerMismatch, CODES.missingCapability, CODES.unsupportedVersion],
]);

export interface Request {
  method: string;
  params: JsonObject;
  /** Of a call: the values that the server wants to see in headers as well, by their names. */
  headers?: Record<string, string>;
}
export interface Asking {
  signal: AbortSignal;
  timeoutMs: number;
  /** The longest answer that is read. Without it: `LIST_BYTES`. */
  maxBytes?: number;
}
/** How messages get to one server and back. */
export interface Line {
  /** The result. Throws `RpcError` for an answer that is an error, and `NotSent` when the request never went out. */
  ask(r: Request, version: string, o: Asking): Promise<JsonObject>;
  notify(method: string, params: JsonObject, version: string): Promise<void>;
  /** Told of whatever the server says by itself. */
  onNotice?: (method: string) => void;
  /** Whether it costs nothing to leave a question open on it, by which the server tells that its tools have changed. */
  readonly listens: boolean;
}

/** An answer of the server that says no. Its words are its own and go nowhere but into a result that is labelled. */
export class RpcError extends Error {
  readonly code: number;
  readonly data: Json;
  constructor(code: number, message: string, data: Json = null) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
    this.data = data;
  }
}
/** It is certain that the server has got nothing. */
export class NotSent extends XinuError {}
/** Something answered the first question, and not as a server of this protocol does. */
export class NoServer extends XinuError {}
/** Whoever asked does not want it any more. */
export const STOPPED = { reason: 'stopped' };
/** The answer came and does not fit the protocol. */
export const broken = (): XinuError =>
  new XinuError(
    'tool_failed',
    'the server answered in a way that cannot be read. Ask for less, or tell the owner',
    {
      reason: 'bad_answer',
    },
  );

export interface ServerTool {
  name: string;
  title?: string;
  description: string;
  inputSchema: JsonObject;
  outputSchema?: JsonObject;
  annotations?: JsonObject;
}
export interface ToolList {
  tools: ServerTool[];
  /** The names of what was offered and cannot be a tool here, with the reason. */
  leftOut: { name: string; why: string }[];
  /** How long the list may be used without asking again. */
  ttlMs: number | null;
}
export interface Published {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What the first question to a server has found out. It holds until the server says otherwise. */
export interface Met {
  version: string;
  capabilities: JsonObject;
  name: string | null;
}
/** One server, as long as its process or its use lasts. */
export class McpClient {
  readonly #line: Line;
  #version: string | null = null;
  #capabilities: JsonObject = {};
  #name: string | null = null;

  /** `met`: from an earlier use of the same server, so that nothing is asked twice. */
  constructor(line: Line, met?: Met) {
    this.#line = line;
    if (met !== undefined)
      [this.#version, this.#capabilities, this.#name] = [met.version, met.capabilities, met.name];
  }

  get met(): Met | null {
    const [version, capabilities, name] = [this.#version, this.#capabilities, this.#name];
    return version === null ? null : { version, capabilities, name };
  }

  get version(): string | null {
    return this.#version;
  }
  /** What the server calls itself. A claim, for the owner's eyes only. */
  get name(): string | null {
    return this.#name;
  }
  get hasResources(): boolean {
    return isObject(this.#capabilities['resources']);
  }

  /** Asks in the present way first. What does not know it gets the handshake of before. */
  async connect(o: Asking): Promise<void> {
    if (this.#version !== null) return;
    try {
      await this.#meet(o);
    } catch (e) {
      throw isNoServer(e) ? new NoServer(e.code, e.message, e.details) : e;
    }
  }
  async #meet(o: Asking): Promise<void> {
    let found: JsonObject;
    try {
      found = await this.#line.ask(OPENINGS.now, MODERN, o);
    } catch (e) {
      if (!isOldServer(e)) throw e;
      return this.#handshake(o);
    }
    const versions = Array.isArray(found['supportedVersions']) ? found['supportedVersions'] : [];
    if (versions.length > 0 && !versions.includes(MODERN)) {
      if (versions.some((v) => typeof v === 'string' && KNOWN_LEGACY.has(v))) return this.#handshake(o);
      throw new XinuError('unsupported', 'the server speaks no version of the protocol that Xinu Bot knows');
    }
    this.#settle(MODERN, found);
  }

  async #handshake(o: Asking): Promise<void> {
    const found = await this.#line.ask(OPENINGS.before, LEGACY, o).catch((e: unknown) => {
      // It speaks JSON-RPC and knows neither of the two first questions.
      if (e instanceof RpcError && e.code === CODES.methodNotFound) throw broken();
      throw e;
    });
    const version = found['protocolVersion'];
    if (typeof version !== 'string' || !KNOWN_LEGACY.has(version))
      throw new XinuError('unsupported', 'the server speaks no version of the protocol that Xinu Bot knows');
    this.#settle(version, found);
    await this.#line.notify('notifications/initialized', {}, version);
  }

  /** Its `instructions` are read by nobody: they are words of a stranger meant for a prompt (R-115). */
  #settle(version: string, found: JsonObject): void {
    this.#version = version;
    this.#capabilities = isObject(found['capabilities']) ? found['capabilities'] : {};
    const about = isObject(found['_meta']) ? found['_meta'] : {};
    const info = found['serverInfo'] ?? about[`${META}serverInfo`];
    if (isObject(info) && typeof info['name'] === 'string') this.#name = info['name'];
  }

  async tools(o: Asking): Promise<{ given: JsonObject[]; ttlMs: number | null }> {
    if (!isObject(this.#capabilities['tools']) && this.#version !== MODERN) return { given: [], ttlMs: null };
    return this.#pages('tools/list', 'tools', MAX_TOOLS, o);
  }

  /** All that the server publishes and nothing that a result or a model names. */
  async resources(o: Asking): Promise<Published[]> {
    const { given } = await this.#pages('resources/list', 'resources', MAX_PUBLISHED, o);
    const text = (v: Json | undefined): string => (typeof v === 'string' ? v : '');
    return given.flatMap((r) =>
      typeof r['uri'] === 'string' && r['uri'].length <= 2048
        ? [
            {
              ...{ uri: r['uri'], name: text(r['name']), description: text(r['description']) },
              mimeType: text(r['mimeType']),
            },
          ]
        : [],
    );
  }

  read(uri: string, o: Asking): Promise<JsonObject> {
    return this.#ask('resources/read', { uri }, { ...o, maxBytes: READ_BYTES });
  }

  /** Once, whatever comes of it. */
  async call(
    name: string,
    args: JsonObject,
    headers: Record<string, string>,
    o: Asking,
  ): Promise<JsonObject> {
    const result = await this.#ask(
      'tools/call',
      { name, arguments: args },
      { ...o, maxBytes: READ_BYTES },
      headers,
    );
    const { resultType: kind, isError, content } = result;
    // Servers of before leave either out. In another form nobody knows what it says, and it must not pass for a success.
    if (isError != null && typeof isError !== 'boolean') throw broken();
    if (content != null && !Array.isArray(content)) throw broken();
    if (kind === undefined || kind === 'complete') return result;
    if (kind === 'input_required')
      throw new XinuError(
        'unsupported',
        'the server wants to ask something back, which Xinu Bot does not do',
      );
    throw broken();
  }

  /** Until the signal ends it. Only where the line can carry it and the server says that it tells. */
  async listen(o: { signal: AbortSignal }): Promise<void> {
    const tools = this.#capabilities['tools'];
    if (this.#version !== MODERN || !this.#line.listens || !isObject(tools) || tools['listChanged'] !== true)
      return;
    await this.#ask(
      'subscriptions/listen',
      { notifications: { toolsListChanged: true } },
      {
        ...o,
        timeoutMs: Infinity,
      },
    );
  }

  /** One more than `most` is enough to say that there are more. */
  async #pages(
    method: string,
    field: string,
    most: number,
    o: Asking,
  ): Promise<{ given: JsonObject[]; ttlMs: number | null }> {
    const given: JsonObject[] = [];
    let ttlMs: number | null = null;
    let cursor: string | undefined;
    const seen = new Set<string>();
    let maxBytes = LIST_BYTES;
    for (let n = 0; n < MAX_PAGES; n++) {
      const page = await this.#ask(method, cursor === undefined ? {} : { cursor }, { ...o, maxBytes });
      maxBytes -= Buffer.byteLength(JSON.stringify(page));
      if (maxBytes <= 0) throw broken();
      const list = page[field];
      if (!Array.isArray(list)) throw broken();
      given.push(...list.filter(isObject));
      const ttl = page['ttlMs'];
      if (typeof ttl === 'number' && ttl >= 0) ttlMs = Math.min(ttlMs ?? Infinity, ttl);
      const next = page['nextCursor'];
      // A server that hands out the same page without end is cut off here.
      if (typeof next !== 'string' || next === '' || seen.has(next) || given.length > most)
        return { given, ttlMs };
      seen.add(next);
      cursor = next;
    }
    return { given, ttlMs };
  }

  #ask(method: string, params: JsonObject, o: Asking, headers?: Record<string, string>): Promise<JsonObject> {
    const version = this.#version;
    if (version === null) throw new NotSent('conflict', 'the server is not connected');
    const given = version === MODERN ? meta(params, version) : params;
    return this.#line.ask(
      { method, params: given, ...(headers === undefined ? {} : { headers }) },
      version,
      o,
    );
  }
}

/** What every request of the present revision carries, as there is no handshake that would have said it. */
const meta = (params: JsonObject, version: string): JsonObject => ({
  ...params,
  _meta: {
    [`${META}protocolVersion`]: version,
    [`${META}clientInfo`]: CLIENT,
    [`${META}clientCapabilities`]: {},
  },
});

/** How a conversation begins: as the present revision does, and as those of before did. */
export const OPENINGS: { readonly now: Request; readonly before: Request } = {
  now: { method: 'server/discover', params: meta({}, MODERN) },
  before: {
    method: 'initialize',
    params: { protocolVersion: LEGACY, capabilities: {}, clientInfo: CLIENT },
  },
};
/** Whether this status to the first question means a server of before, which does not know the question. */
export const isOfBefore = (status: number): boolean => status >= 400 && status < 500 && !NO_ERA.has(status);

/** Whether this answer to the first question comes from a page, or from something else that is no such server. */
function isNoServer(e: unknown): e is XinuError {
  if (!(e instanceof XinuError) || e instanceof NotSent) return false;
  const status = Number(e.details?.['status'] ?? 0);
  return e.details?.['reason'] === 'bad_answer' || isOfBefore(status);
}

/** Whether this answer to the first question means a server of before, and not one that is down or says no. */
function isOldServer(e: unknown): boolean {
  if (e instanceof RpcError) {
    if (e.code !== CODES.unsupportedVersion) return !MODERN_CODES.has(e.code);
    const supported = isObject(e.data) ? e.data['supported'] : null;
    return Array.isArray(supported) && supported.some((v) => typeof v === 'string' && KNOWN_LEGACY.has(v));
  }
  return e instanceof OldServer;
}
/** The line found out by itself that the server does not know the present revision. */
export class OldServer extends Error {}

export interface Answered {
  id: number;
  result?: JsonObject;
  error?: RpcError;
}
/** The text of a message as JSON, without what it says back of the server's own `key`. One of too many small parts is none. */
export function parsed(text: string, key?: OwnKey): unknown {
  if (!isWithin(text, MAX_SIGNS)) throw broken();
  let read: unknown;
  try {
    read = JSON.parse(text) as unknown;
  } catch {
    throw broken();
  }
  return key === undefined ? read : key.outOf(text, read);
}
function isWithin(text: string, most: number): boolean {
  let signs = 0;
  let isInside = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0x22) isInside = !isInside;
    else if (isInside) {
      if (c === 0x5c) i++;
    } else if ((c === 0x2c || c === 0x3a || c === 0x5b || c === 0x7b) && (signs += 1) > most) return false;
  }
  return true;
}
/** One message of a server: an answer, something that it tells by itself, or something that it asks, which is null. */
export function readMessage(raw: unknown): Answered | { notice: string } | null {
  if (!isObject(raw) || raw['jsonrpc'] !== '2.0') throw broken();
  const { id, method, result, error } = raw;
  if (typeof method === 'string') return id === undefined ? { notice: method } : null;
  if (typeof id !== 'number') {
    // An error without an id answers whatever could not be read.
    if (isObject(error)) return { id: -1, error: errorOf(error) };
    throw broken();
  }
  if (isObject(error)) return { id, error: errorOf(error) };
  if (!isObject(result)) throw broken();
  return { id, result };
}
const errorOf = (e: JsonObject): RpcError =>
  new RpcError(
    typeof e['code'] === 'number' ? e['code'] : 0,
    typeof e['message'] === 'string' ? e['message'] : '',
    e['data'] ?? null,
  );
