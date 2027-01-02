/**
 * The stand-in for the model, as `codex-plan/check.ts` has one for OpenAI's program: it speaks the published format of the
 * Gemini interface, reads in each request what a model could call, and calls what the trial tells it to. It keeps names,
 * kinds and sizes, never the maker's own texts.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

type Obj = Record<string, unknown>;
/** The small model that the program asks beside the talk, for its title. It is never given a call. */
const TITLES = 'flash-lite';
export interface Declared {
  name: string;
  schema: Obj;
}
export interface Seen {
  path: string;
  tools: Declared[];
  /** Kinds of tools that the vendor runs itself, such as its search. */
  vendorTools: string[];
  systemBytes: number;
  words: string;
  /** What came back for a call: the name and the start of the answer. */
  results: { name: string; answer: string }[];
}
export type Call = { name: string; args: Obj };

const obj = (v: unknown): Obj => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export class StandIn {
  readonly seen: Seen[] = [];
  /** Called once, by the next request that holds the mark. */
  next: Call | null = null;
  /** Only a request with this in the words of its user is the talk itself; others ask for a title and the like. */
  mark = 'no mark yet';
  /** What the talk gets instead of an answer: nothing at all, or this status of the published interface. */
  instead: 'silence' | { status: number; body: unknown } | null = null;
  #server = createServer((q, a) => {
    const chunks: Buffer[] = [];
    q.on('data', (c: Buffer) => chunks.push(c));
    q.on('end', () => this.#answer(q.url ?? '', Buffer.concat(chunks).toString('utf8'), a));
  });
  async open(): Promise<string> {
    await new Promise<void>((up) => this.#server.listen(0, '127.0.0.1', up));
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }
  close(): void {
    this.#server.closeAllConnections();
    this.#server.close();
  }

  #answer(path: string, raw: string, a: import('node:http').ServerResponse): void {
    let body: Obj = {};
    try {
      body = obj(JSON.parse(raw));
    } catch {
      // A request without a body, such as the list of models.
    }
    const contents = list(body['contents']).map(obj);
    const last = contents.at(-1);
    const parts = contents.flatMap((c) => list(c['parts']).map(obj));
    const words = parts.map((p) => (typeof p['text'] === 'string' ? p['text'] : '')).join('\n');
    const tools = list(body['tools']).map(obj);
    const seen: Seen = {
      path: path.replace(/key=[^&]+/, 'key='),
      tools: tools
        .flatMap((t) => list(t['functionDeclarations']).map(obj))
        .map((f) => ({ name: String(f['name']), schema: obj(f['parametersJsonSchema'] ?? f['parameters']) })),
      vendorTools: tools.flatMap((t) => Object.keys(t).filter((k) => k !== 'functionDeclarations')),
      systemBytes: JSON.stringify(body['systemInstruction'] ?? '').length,
      words: JSON.stringify(body),
      results: list(last?.['parts'])
        .map((p) => obj(obj(p)['functionResponse']))
        .filter((r) => r['name'] !== undefined)
        .map((r) => ({ name: String(r['name']), answer: JSON.stringify(r['response']) })),
    };
    this.seen.push(seen);
    if (path.includes('countTokens')) return this.#json(a, { totalTokens: 10 });
    if (!path.includes('enerateContent')) return this.#json(a, { models: [] });
    const isTalk = words.includes(this.mark) && !path.includes(TITLES);
    const { instead } = this;
    if (isTalk && instead === 'silence') return;
    if (isTalk && instead !== null && instead !== 'silence') {
      a.writeHead(instead.status, { 'content-type': 'application/json' });
      a.end(JSON.stringify(instead.body));
      return;
    }
    const call = isTalk ? this.next : null;
    if (call !== null) this.next = null;
    const part =
      call === null
        ? { text: 'All right.' }
        : { functionCall: { id: `call-${this.seen.length}`, ...call }, thoughtSignature: 'c3RhbmQtaW4=' };
    const answer = {
      candidates: [{ index: 0, content: { role: 'model', parts: [part] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
      modelVersion: 'stand-in',
      responseId: `r-${this.seen.length}`,
    };
    if (!path.includes('stream')) return this.#json(a, answer);
    a.writeHead(200, { 'content-type': 'text/event-stream' });
    a.end(`data: ${JSON.stringify(answer)}\r\n\r\n`);
  }
  #json(a: import('node:http').ServerResponse, body: unknown): void {
    a.writeHead(200, { 'content-type': 'application/json' });
    a.end(JSON.stringify(body));
  }
}
