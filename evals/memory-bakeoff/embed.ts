import { spawn, type ChildProcess } from 'node:child_process';

export interface Model {
  name: string;
  file: string;
  dim: number;
  /** What the model card asks for before a question and before a text. */
  query: string;
  text: string;
  pooling: 'cls' | 'mean' | 'last';
}
export const MODELS: Model[] = [
  {
    name: 'bge-small',
    file: 'bge-small.gguf',
    dim: 384,
    query: 'Represent this sentence for searching relevant passages: ',
    text: '',
    pooling: 'cls',
  },
  { name: 'granite-97m', file: 'granite.gguf', dim: 384, query: '', text: '', pooling: 'cls' },
  { name: 'bekko-a25m', file: 'bekko.gguf', dim: 384, query: '', text: '', pooling: 'mean' },
  {
    name: 'qwen3-0.6b',
    file: 'qwen3.gguf',
    dim: 1024,
    query:
      'Instruct: Given a question to a personal assistant, retrieve the stored notes that answer it\nQuery:',
    text: '',
    pooling: 'last',
  },
];

/** One llama.cpp server on a local port as a child process; it loads GGUF files only and runs offline. */
export class Llama {
  private child: ChildProcess | undefined;
  readonly port: number;
  startedMs = 0;
  constructor(port: number) {
    this.port = port;
  }
  async start(file: string, args: readonly string[], waitMs = 60_000): Promise<void> {
    const t0 = performance.now();
    const common = [
      '--host',
      '127.0.0.1',
      '--port',
      String(this.port),
      '--offline',
      '--no-webui',
      '--log-disable',
    ];
    const child = spawn('nice', ['-n', '10', 'llama-server', '-m', file, ...common, ...args], {
      stdio: 'ignore',
    });
    this.child = child;
    let ended = false;
    child.on('exit', () => (ended = true));
    child.on('error', () => (ended = true));
    while (performance.now() - t0 < waitMs) {
      if (ended) throw new Error('embedder ended at start');
      const ok = await fetch(`http://127.0.0.1:${this.port}/health`).then(
        (r) => r.ok,
        () => false,
      );
      if (ok) {
        this.startedMs = performance.now() - t0;
        return;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('embedder did not start');
  }
  get pid(): number {
    return this.child?.pid ?? 0;
  }
  async post<T>(path: string, body: unknown, ms = 120_000): Promise<T> {
    const r = await fetch(`http://127.0.0.1:${this.port}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ms),
    });
    if (!r.ok) throw new Error(`embedder answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return (await r.json()) as T;
  }
  /** Unit vectors, one after another. */
  async embed(texts: readonly string[], dim: number, batch = 256): Promise<Float32Array> {
    const out = new Float32Array(texts.length * dim);
    for (let s = 0; s < texts.length; s += batch) {
      const r = await this.post<{ data: { index: number; embedding: string }[] }>('/v1/embeddings', {
        input: texts.slice(s, s + batch),
        encoding_format: 'base64',
      });
      for (const d of r.data) {
        const b = Buffer.from(d.embedding, 'base64');
        out.set(
          new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)),
          (s + d.index) * dim,
        );
      }
    }
    return out;
  }
  async rerank(query: string, documents: readonly string[]): Promise<number[]> {
    const r = await this.post<{ results: { index: number; relevance_score: number }[] }>('/v1/rerank', {
      query,
      documents,
    });
    const out = documents.map(() => -Infinity);
    for (const x of r.results) out[x.index] = x.relevance_score;
    return out;
  }
  async stop(): Promise<void> {
    const c = this.child;
    if (c === undefined || c.exitCode !== null || c.signalCode !== null) return;
    await new Promise<void>((done) => {
      c.on('exit', () => done());
      c.kill('SIGTERM');
    });
  }
}

/** Apple's embeddings, through the command built from `apple/embed.swift`; `file` is its mode. */
export const APPLE: Model[] = [
  { name: 'apple-contextual', file: 'contextual', dim: 512, query: '', text: '', pooling: 'mean' },
  { name: 'apple-sentence', file: 'sentence', dim: 512, query: '', text: '', pooling: 'mean' },
];
export async function apple(program: string, model: Model, texts: readonly string[]): Promise<Float32Array> {
  const child = spawn('nice', ['-n', '10', program, model.file], { stdio: ['pipe', 'pipe', 'ignore'] });
  const parts: Buffer[] = [];
  child.stdout.on('data', (b: Buffer) => parts.push(b));
  const ended = new Promise<number | null>((done) => child.on('close', done));
  child.stdin.end(texts.map((t) => JSON.stringify(t) + '\n').join(''));
  const code = await ended;
  const all = Buffer.concat(parts);
  if (code !== 0 || all.length !== texts.length * model.dim * 4)
    throw new Error(`apple embedder ended with ${code}`);
  return new Float32Array(all.buffer.slice(all.byteOffset, all.byteOffset + all.byteLength));
}
