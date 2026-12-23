import type { MessageBlock } from '@xinu/proto';
import { LeaseLost, type RunContext } from '../engine/types.ts';
import type { IdPrefix } from '../ids.ts';
import type { Redactor } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';

/** Text of a block that is being written. The gateway joins and sends it; it is never stored. */
export interface DeltaSink {
  push(d: { threadId: string; messageId: string; blockIndex: number; text: string }): void;
}
declare module '../host.ts' {
  interface PortMap {
    /** L02. Without it nobody listens. */
    deltas: DeltaSink;
  }
}

interface ScreenParts {
  store: () => Store;
  redactor: () => Redactor;
  deltas: () => DeltaSink | null;
  newId: (p: IdPrefix) => string;
}

/** What the owner sees of an attended run while it answers: pieces, then whole blocks, then the message (rule 8). */
export class Screen {
  readonly #p: ScreenParts;
  readonly #ctx: RunContext;
  /** The message that is being written. One that is made again keeps its id, so that it takes the old one's place. */
  #messageId: string | null = null;
  readonly #blocks = new Map<number, { at: number; text: string }>();

  constructor(p: ScreenParts, ctx: RunContext) {
    this.#p = p;
    this.#ctx = ctx;
  }

  /**
   * After a crash: writes the messages of answers that were kept and never became one. `answers` are the texts of all
   * answers of the run, oldest first.
   */
  repair(answers: readonly string[][]): void {
    const { run } = this.#ctx;
    const { written, open } = this.#p.store().readTx((r) => {
      const bots = r
        .prepare("SELECT count(*) AS n FROM messages WHERE run_id = ? AND role = 'bot'")
        .get([run.id]);
      const last = r
        .prepare(
          `SELECT json_extract(payload, '$.messageId') AS id FROM events
           WHERE thread_id = ? AND type = 'message.block' AND created_at >= ? ORDER BY seq DESC LIMIT 1`,
        )
        .get([run.threadId, run.createdAt])?.['id'];
      const there = r.prepare('SELECT 1 AS n FROM messages WHERE id = ?').get([String(last)]);
      return {
        written: Number(bots?.['n']),
        open: typeof last === 'string' && there === undefined ? last : null,
      };
    });
    this.#messageId = open;
    for (const texts of answers.slice(written)) {
      texts.forEach((text, i) => this.#blocks.set(i, { at: i, text }));
      this.end();
    }
  }

  text(index: number, piece: string, done: boolean): void {
    let block = this.#blocks.get(index);
    if (block === undefined) this.#blocks.set(index, (block = { at: this.#blocks.size, text: '' }));
    block.text += piece;
    const messageId = this.#id();
    const { threadId } = this.#ctx.run;
    if (piece !== '') this.#p.deltas()?.push({ threadId, messageId, blockIndex: block.at, text: piece });
    if (!done || block.text === '') return;
    const payload = { messageId, blockIndex: block.at, block: this.#block(block.text) };
    this.#write((t) => t.append({ type: 'message.block', threadId, payload }));
  }

  /** What was shown of the present message does not count; the next one takes its place. */
  again(): void {
    this.#blocks.clear();
  }

  /** The present message is whole. */
  end(): void {
    const texts = [...this.#blocks.values()]
      .filter((b) => b.text.trim() !== '')
      .map((b) => this.#block(b.text));
    this.#blocks.clear();
    if (texts.length === 0) return;
    this.#put({ role: 'bot', source: 'bot', origin: 'agent', blocks: texts });
  }

  /** A sentence written by code, in the place of an answer that did not come. */
  say(text: string): void {
    this.again();
    this.#put({ role: 'system', source: 'system', origin: 'system', blocks: [{ type: 'text', text }] });
  }

  #put(m: Omit<Parameters<Tx['putMessage']>[0], 'id' | 'threadId' | 'runId'>): void {
    const id = this.#id();
    this.#messageId = null;
    const { id: runId, threadId } = this.#ctx.run;
    this.#write((t) => t.putMessage({ ...m, id, threadId, runId }));
  }
  #id(): string {
    return (this.#messageId ??= this.#p.newId('msg'));
  }
  #block(text: string): MessageBlock {
    return { type: 'text', text: this.#p.redactor().redact(text, 'store').text };
  }

  /** What was said before a stop is still written while the run ends; nothing is once another worker has it. */
  #write(fn: (t: Tx) => void): void {
    const { run } = this.#ctx;
    try {
      this.#ctx.commit(fn);
    } catch (e) {
      if (!(e instanceof LeaseLost)) throw e;
      this.#p.store().tx((t) => {
        const now = t.prepare('SELECT state, generation FROM runs WHERE id = ?').get([run.id]);
        if (now?.['state'] === 'running' && now['generation'] === run.generation) fn(t);
      });
    }
  }
}
