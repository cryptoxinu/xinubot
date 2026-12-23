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

/** Well under what the store takes for one block, as it cleans each of them once more. */
const BLOCK = 90_000;

/** A text on its way, and how much of it was told. The blocks of an answer come one after the other. */
interface OpenBlock {
  text: string;
  told: number;
}

/** Cuts at a line where there is one near the end, and never inside a character. */
function pieces(text: string, most: number): string[] {
  const all: string[] = [];
  let rest = text;
  while (rest.length > most) {
    const line = rest.lastIndexOf('\n', most - 1) + 1;
    let at = line > most / 2 ? line : most;
    if (/[\uD800-\uDBFF]/.test(rest.charAt(at - 1))) at -= 1;
    all.push(rest.slice(0, at));
    rest = rest.slice(at);
  }
  return [...all, rest];
}

/** What the owner sees of an attended run while it answers: pieces, then whole blocks, then the message (rule 8). */
export class Screen {
  readonly #p: ScreenParts;
  readonly #ctx: RunContext;
  /** The message that is being written. One that is made again keeps its id, so that it takes the old one's place. */
  #messageId: string | null = null;
  readonly #open = new Map<number, OpenBlock>();
  /** The blocks of the present message as they are stored, each at its index. */
  #settled: MessageBlock[] = [];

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
      texts.forEach((text, i) => this.#open.set(i, { text, told: 0 }));
      this.end();
    }
  }

  text(index: number, piece: string, done: boolean): void {
    let block = this.#open.get(index);
    if (block === undefined) this.#open.set(index, (block = { text: '', told: 0 }));
    block.text += piece;
    // One without a word in it is no block, and has no index.
    if (block.text.trim() !== '') this.#tell(block);
    if (!done) return;
    this.#open.delete(index);
    const { threadId } = this.#ctx.run;
    const messageId = this.#id();
    const from = this.#settled.length;
    const blocks = this.#settle(block.text);
    if (blocks.length === 0) return;
    this.#write((t) =>
      blocks.forEach((b, i) => {
        t.append({
          type: 'message.block',
          ...{ threadId, payload: { messageId, blockIndex: from + i, block: b } },
        });
      }),
    );
  }

  /** What was shown of the present message does not count; the next one takes its place. */
  again(): void {
    this.#open.clear();
    this.#settled = [];
  }

  /** The present message is whole. */
  end(): void {
    for (const { text } of this.#open.values()) this.#settle(text);
    const blocks = this.#settled;
    this.again();
    if (blocks.length === 0) return;
    this.#put({ role: 'bot', source: 'bot', origin: 'agent', blocks });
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
  #tell(block: OpenBlock): void {
    const { threadId } = this.#ctx.run;
    const text = block.text.slice(block.told);
    block.told = block.text.length;
    if (text === '') return;
    this.#p.deltas()?.push({ threadId, messageId: this.#id(), blockIndex: this.#settled.length, text });
  }
  /**
   * The blocks that a finished text makes. Cleaning can make it longer, so it is cut afterwards, and what is told now
   * is the same as what the message holds in the end.
   */
  #settle(text: string): MessageBlock[] {
    if (text.trim() === '') return [];
    const clean = this.#p.redactor().redact(text, 'store').text;
    const blocks = pieces(clean, BLOCK).map((t): MessageBlock => ({ type: 'text', text: t }));
    this.#settled = [...this.#settled, ...blocks];
    return blocks;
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
