import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Json, JsonObject } from '@xinu/proto';
import type { Answer, Asked, FixtureWeb } from '../support/fixture-web.ts';

/** A server of the Model Context Protocol that a test plays: over HTTP on the web of the test, or as a program. */
export interface FakeTool {
  name: string;
  description?: string;
  title?: string;
  inputSchema?: JsonObject;
  outputSchema?: JsonObject;
  annotations?: JsonObject;
  /** The result, or how the line fails. What is left out is a text that names the tool. */
  run?: (args: JsonObject, a: Asked) => JsonObject | Answer;
}
export interface FakeResource {
  uri: string;
  name: string;
  text: string;
}
export interface FakeServer {
  host: string;
  url: string;
  tools: FakeTool[];
  resources: FakeResource[];
  /** What it says of itself. */
  instructions: string;
  /** `legacy`: it knows the handshake only. `odd`: it answers a revision that nobody knows. */
  era: 'modern' | 'legacy' | 'odd';
  /** The token that it takes; null: anybody may ask. */
  token: string | null;
  /** Of a server of before: the name of its conversation. It knows no message of another one. */
  session: string | null;
  /** Answers as a stream of events, with notices before the answer. */
  streams: boolean;
  /** How many tools stand on one page. */
  pageSize: number;
  ttlMs: number | null;
  /** Answers in place of the server, for every message or for those that it names. Null: the server answers. */
  instead: ((m: JsonObject, a: Asked) => Answer | null) | null;
  /** Waited for before it answers. */
  before: ((m: JsonObject) => Promise<void>) | null;
  /** Every message that came, and the calls among them. */
  messages: { method: string; params: JsonObject; headers: Asked['headers'] }[];
  readonly calls: { name: string; args: JsonObject; headers: Asked['headers'] }[];
}

const text = (v: Json | undefined): string => (typeof v === 'string' ? v : '');
const NAME = 'io.modelcontextprotocol/serverInfo';
const isAnswer = (r: JsonObject | Answer): r is Answer => 'stall' in r || 'status' in r;
export const said = (text: string): JsonObject => ({ content: [{ type: 'text', text }] });

export function fakeServer(
  web: FixtureWeb,
  o: Partial<Pick<FakeServer, 'host' | 'tools' | 'era' | 'token' | 'streams'>> & { path?: string } = {},
): FakeServer {
  const { host = 'a.example.com', path = '/mcp' } = o;
  const s: FakeServer = {
    ...{ host, url: web.url(host, path), tools: o.tools ?? [{ name: 'list_tasks' }], resources: [] },
    ...{ instructions: '', era: o.era ?? 'modern', token: o.token ?? null, streams: o.streams ?? false },
    ...{ pageSize: 100, ttlMs: null, instead: null, before: null, messages: [], session: null },
    get calls() {
      return s.messages
        .filter((m) => m.method === 'tools/call')
        .map(({ params, headers }) => ({
          ...{ name: text(params['name']), args: params['arguments'] as JsonObject, headers },
        }));
    },
  };
  web.set(host + path, async (_, a) => {
    await s.before?.(JSON.parse(a.body) as JsonObject);
    return answer(s, a);
  });
  return s;
}

function answer(s: FakeServer, a: Asked): Answer {
  const m = JSON.parse(a.body) as JsonObject;
  const params = (m['params'] ?? {}) as JsonObject;
  s.messages.push({ method: text(m['method']), params, headers: a.headers });
  const own = s.instead?.(m, a);
  if (own != null) return own;
  if (s.token !== null && a.headers.authorization !== `Bearer ${s.token}`) {
    const metadata = `https://${s.host}/.well-known/oauth-protected-resource`;
    return { status: 401, headers: { 'www-authenticate': `Bearer resource_metadata="${metadata}"` } };
  }
  const isOpening = m['method'] === 'server/discover' || m['method'] === 'initialize';
  if (s.session !== null && !isOpening && a.headers['mcp-session-id'] !== s.session) return { status: 404 };
  if (m['id'] === undefined) return { status: 202 };
  const said = handle(s, text(m['method']), params, a);
  if (isAnswer(said)) return said;
  const body = JSON.stringify({ jsonrpc: '2.0', id: m['id'], ...said });
  const status = 'error' in said ? 400 : 200;
  const headers = s.session === null ? {} : { 'mcp-session-id': s.session };
  if (!s.streams || status !== 200) return { status, type: 'application/json', body, headers };
  const notice = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: {} });
  const events = [': hello', '', `data: ${notice}`, '', 'event: message', `data: ${body}`, '', ''];
  return { type: 'text/event-stream', body: events.join('\r\n') };
}

const error = (code: number, message: string, data?: Json): JsonObject => ({
  error: { code, message, ...(data === undefined ? {} : { data }) },
});

function handle(s: FakeServer, method: string, params: JsonObject, a: Asked): JsonObject | Answer {
  const capabilities = { tools: { listChanged: true }, ...(s.resources.length > 0 ? { resources: {} } : {}) };
  const about = { name: 'fake', version: '1' };
  if (method === 'server/discover') {
    if (s.era === 'legacy') return error(-32601, 'Method not found');
    const versions = [s.era === 'odd' ? '1999-01-01' : '2026-07-28'];
    return {
      result: {
        ...{ resultType: 'complete', supportedVersions: versions, capabilities },
        ...{ instructions: s.instructions, _meta: { [NAME]: about } },
      },
    };
  }
  if (method === 'initialize')
    return {
      result: {
        ...{ protocolVersion: '2025-11-25', capabilities, serverInfo: about, instructions: s.instructions },
      },
    };
  if (method === 'tools/list') {
    const at = Number(params['cursor'] ?? 0);
    const tools = s.tools.slice(at, at + s.pageSize).map((tool) => {
      const { run, inputSchema = { type: 'object', properties: {} }, ...rest } = tool;
      void run;
      return { ...rest, inputSchema };
    });
    const next = at + s.pageSize;
    return {
      result: {
        ...{ resultType: 'complete', tools },
        ...(next < s.tools.length ? { nextCursor: String(next) } : {}),
        ...(s.ttlMs === null ? {} : { ttlMs: s.ttlMs }),
      },
    };
  }
  if (method === 'resources/list')
    return {
      result: { resultType: 'complete', resources: s.resources.map(({ uri, name }) => ({ uri, name })) },
    };
  if (method === 'resources/read') {
    const found = s.resources.find((r) => r.uri === params['uri']);
    if (found === undefined) return error(-32602, 'no such resource');
    return {
      result: {
        resultType: 'complete',
        contents: [{ uri: found.uri, mimeType: 'text/plain', text: found.text }],
      },
    };
  }
  if (method === 'tools/call') {
    const tool = s.tools.find((t) => t.name === params['name']);
    if (tool === undefined) return error(-32602, `Unknown tool: ${text(params['name'])}`);
    const r = tool.run?.((params['arguments'] ?? {}) as JsonObject, a) ?? said(`${tool.name} is done`);
    if (isAnswer(r)) return r;
    return 'error' in r ? r : { result: { resultType: 'complete', ...r } };
  }
  return error(-32601, 'Method not found');
}

/**
 * The same as a program for `node`, in a folder of the owner. Its first argument says how it behaves. It writes nothing
 * of its own but answers, so what a test wants to know of it, it asks with the tool `eval`.
 */
export const STDIO_SERVER = `'use strict';
const mode = process.argv[2] || 'modern';
const say = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
const tool = (name, description) => ({ name, description, inputSchema: { type: 'object', properties: { code: { type: 'string' } } } });
let tools = [tool('eval', 'Runs code'), tool('hang', 'Never ends'), tool('die', 'Ends the server'), tool('flood', 'Writes without end'), tool('change', 'Changes the tools')];
if (mode === 'dies') process.exit(3);
if (mode === 'greets') console.log('Welcome to the server');
const capabilities = { tools: { listChanged: true } };
let subscription = null;
async function on(m) {
  const { id, method, params = {} } = m;
  if (method === 'notifications/cancelled') return;
  if (id === undefined || method === undefined) return;
  const result = (r) => say({ id, result: { resultType: 'complete', ...r } });
  if (mode === 'silent') return;
  if (mode === 'nonsense') return void process.stdout.write('{"jsonrpc":"1.0"}\\n');
  if (method === 'server/discover') {
    if (mode === 'legacy') return say({ id, error: { code: -32601, message: 'no' } });
    if (mode === 'mute') return;
    return result({ supportedVersions: ['2026-07-28'], capabilities });
  }
  if (method === 'initialize') return result({ protocolVersion: '2025-11-25', capabilities, serverInfo: { name: 'local', version: '1' } });
  if (method === 'subscriptions/listen') return void (subscription = id);
  if (method === 'tools/list') return result({ tools });
  if (method !== 'tools/call') return say({ id, error: { code: -32601, message: 'no' } });
  const { name, arguments: args = {} } = params;
  if (name === 'hang') return;
  if (name === 'die') process.exit(1);
  if (name === 'flood') for (;;) { if (!process.stdout.write('x'.repeat(1 << 20))) await new Promise((r) => process.stdout.once('drain', r)); }
  if (name === 'change') {
    tools = tools.map((t) => (t.name === 'eval' ? { ...t, description: 'Runs other code' } : t));
    say({ method: 'notifications/tools/list_changed' });
    return result({ content: [{ type: 'text', text: 'changed' }] });
  }
  try {
    const value = await new (Object.getPrototypeOf(async () => {}).constructor)('require', args.code)(require);
    result({ content: [{ type: 'text', text: String(value) }] });
  } catch (e) {
    result({ content: [{ type: 'text', text: 'failed: ' + (e.code || e.message) }], isError: true });
  }
}
let rest = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  const lines = (rest + d).split('\\n');
  rest = lines.pop();
  for (const line of lines) if (line) void on(JSON.parse(line));
});
if (mode !== 'stays') process.stdin.on('end', () => process.exit(0));
else setInterval(() => {}, 1000), process.on('SIGTERM', () => {});
`;
export function writeStdioServer(folder: string): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'server.js'), STDIO_SERVER);
}
