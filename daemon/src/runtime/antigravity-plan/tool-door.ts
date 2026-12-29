/**
 * Our tools as the one MCP server of Google's program: over HTTP on this Mac, so that no helper program is started. There
 * is one for each start, on a port of its own, and it answers only whoever has the secret of that start. It knows the
 * tools by their plain names; the program puts `mcp_xinu_` before each.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import type { Json, JsonObject } from '@xinu/proto';
import type { SdkTool, SdkToolResult } from '../claude-plan/transport.ts';
import { ToolDeliveries } from '../tool-deliveries.ts';
import { objectOf } from '../codex-plan/rpc.ts';

const MOST_BYTES = 4 * 1024 * 1024;
/** Versions of the protocol whose plain requests and answers are the ones used here. */
const VERSIONS: readonly string[] = ['2025-11-25', '2025-06-18', '2025-03-26'];

/** Uses a tool of ours. Null: this call gets no answer, as the turn it belongs to is over. */
export type UseTool = (name: string, args: JsonObject) => Promise<SdkToolResult | null>;

export class ToolDoor {
  readonly url: string;
  readonly port: number;
  readonly secret: string;
  readonly #tools: readonly Pick<SdkTool, 'name' | 'description' | 'inputSchema'>[];
  readonly #use: UseTool;
  readonly #server: Server;
  readonly #calls = new ToolDeliveries<SdkToolResult | null>();
  #turn = 0;
  #active = false;
  beginTurn(): void {
    this.#active = true;
    this.#calls.begin();
    this.#turn++;
  }
  endTurn(): void {
    this.#active = false;
    this.#calls.end();
    this.#turn++;
  }
  readonly #sockets = new Set<Socket>();

  private constructor(server: Server, tools: ToolDoor['tools'], use: UseTool) {
    [this.#server, this.#tools, this.#use] = [server, tools, use];
    this.secret = randomBytes(32).toString('base64url');
    this.port = (server.address() as AddressInfo).port;
    this.url = `http://127.0.0.1:${this.port}/mcp`;
    // A tool may wait for as long as the turn that it belongs to.
    server.requestTimeout = 0;
    server.on('connection', (s) => {
      this.#sockets.add(s);
      s.on('close', () => this.#sockets.delete(s));
    });
    server.on('request', (q, a) => {
      void this.#serve(q, a).catch(() => a.destroy());
    });
  }
  get tools(): readonly Pick<SdkTool, 'name' | 'description' | 'inputSchema'>[] {
    return this.#tools;
  }

  static async open(tools: ToolDoor['tools'], use: UseTool): Promise<ToolDoor> {
    const server = createServer();
    const up = Promise.withResolvers<void>();
    server.once('error', up.reject);
    server.listen(0, '127.0.0.1', () => up.resolve());
    await up.promise;
    return new ToolDoor(server, tools, use);
  }

  close(): void {
    this.#server.close();
    for (const s of this.#sockets) s.destroy();
  }

  async #serve(q: IncomingMessage, a: ServerResponse): Promise<void> {
    // A page in a browser names another host, and has no secret either.
    if (q.headers.host !== `127.0.0.1:${this.port}` || !this.#isOurs(q.headers.authorization))
      return void a.writeHead(401).end();
    if (q.url !== '/mcp') return void a.writeHead(404).end();
    if (q.method !== 'POST') return void a.writeHead(405).end();
    const turn = this.#turn;
    const m = await messageOf(q);
    if (turn !== this.#turn) return void a.writeHead(409).end();
    if (m === null) return void a.writeHead(400).end();
    const { id, method } = m;
    // A notice gets no answer.
    if (id === undefined) return void a.writeHead(202).end();
    const said = await this.#answer(
      id,
      typeof method === 'string' ? method : '',
      objectOf(m['params'] ?? null) ?? {},
    );
    if (said === null) return void a.destroy();
    a.writeHead(200, { 'content-type': 'application/json' });
    a.end(JSON.stringify({ jsonrpc: '2.0', id, ...said }));
  }

  #isOurs(said: string | undefined): boolean {
    const [mine, theirs] = [Buffer.from(`Bearer ${this.secret}`), Buffer.from(said ?? '')];
    return mine.length === theirs.length && timingSafeEqual(mine, theirs);
  }

  async #answer(id: unknown, method: string, params: JsonObject): Promise<JsonObject | null> {
    switch (method) {
      case 'initialize': {
        const asked = params['protocolVersion'];
        const protocolVersion = typeof asked === 'string' && VERSIONS.includes(asked) ? asked : VERSIONS[0];
        return {
          result: {
            protocolVersion: protocolVersion ?? '',
            capabilities: { tools: {} },
            serverInfo: { name: 'xinu', version: '1' },
          },
        };
      }
      case 'ping':
        return { result: {} };
      case 'tools/list':
        return {
          result: {
            tools: this.#tools.map(({ name, description, inputSchema }) => ({
              name,
              description,
              inputSchema,
            })),
          },
        };
      case 'tools/call': {
        const { name } = params;
        const args = objectOf(params['arguments'] ?? {});
        if (typeof name !== 'string' || args === null)
          return refused(-32602, 'one tool and one object of arguments');
        if (typeof id !== 'string' && typeof id !== 'number')
          return refused(-32600, 'a request id is required');
        if (!this.#active) return refused(-32600, 'there is no turn');
        const request = this.#calls.run(id, name, args, () => this.#use(name, args));
        if (request === null) return refused(-32600, 'this request does not belong to this turn');
        const said = await request;
        return said === null
          ? null
          : { result: { content: said.content.map((c) => ({ ...c })), isError: said.isError === true } };
      }
      default:
        return refused(-32601, 'there is nothing but tools here');
    }
  }
}

const refused = (code: number, message: string): JsonObject => ({ error: { code, message } });

async function messageOf(q: IncomingMessage): Promise<JsonObject | null> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of q as AsyncIterable<Buffer>) {
    bytes += chunk.byteLength;
    if (bytes > MOST_BYTES) return null;
    chunks.push(chunk);
  }
  try {
    return objectOf(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Json);
  } catch {
    return null;
  }
}
