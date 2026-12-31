import type { MessageBlock } from '@xinu/proto';
import { LeaseLost, type RunContext } from '../engine/types.ts';
import type { DeltaSink } from '../gateway/ports.ts';
import type { IdPrefix } from '../ids.ts';
import type { Redactor } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import type { AnsweredBy } from '../store/messages.ts';
import type { Citations } from '../web/citations.ts';

interface ScreenParts {
  store: () => Store;
  redactor: () => Redactor;
  deltas: () => DeltaSink | null;
  /** The model has read something of the vault in this chat: a half-finished text could show it, so only whole ones are shown. */
  isClosed?: (threadId: string) => boolean;
  newId: (p: IdPrefix) => string;
  /** Puts links in the place of the marks of sources, when something here knows them. */
  citations?: () => Pick<Citations, 'render'> | null;
  /** An answer as the owner's rules for the work of its run want it (L89b). */
  mended?: (r: Pick<Tx, 'prepare'>, runId: string, text: string) => string;
}

/** Well under what the store takes for one block, as it cleans each of them once more. */
const BLOCK = 90_000;

/** All blocks of one message, as they are sent. The gateway refuses a message of 1 MB. */
const MESSAGE_BYTES = 900_000;
const sizeOf = (b: MessageBlock): number => Buffer.byteLength(JSON.stringify(b)) + 1;

/** One message of an answer as it is stored: each block at its index. */
interface Part {
  id: string;
  blocks: MessageBlock[];
  bytes: number;
}
/** A text on its way, and how much of it was told. The blocks of an answer come one after the other. */
interface OpenBlock {
  text: string;
  told: number;
  /** So much of it was looked through, and whether the store would take it as it is. */
  looked: number;
  isClean: boolean;
}
/** So much of what was looked through is looked at once more, for what only a longer text shows. */
const AGAIN = 1000;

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

type Settled = { messageId: string; blockIndex: number; block: MessageBlock };

/** What the owner sees of an attended run while it answers: pieces, then whole blocks, then the message (rule 8). */
export class Screen {
  readonly #p: ScreenParts;
  readonly #ctx: RunContext;
  /** The ids given to the present answer. One that is made again keeps them, so that it takes the old one's place. */
  #ids: string[] = [];
  readonly #open = new Map<number, OpenBlock>();
  /** The messages of the present answer: more than one only when it is too long for one. */
  #parts: Part[] = [];
  /** Finished blocks of it that no event has told, as it may still not count. */
  #held: Settled[] = [];
  /** Something of it stands on the devices as live text. */
  #isLive = false;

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
    let { written, open } = this.#p.store().readTx((r) => {
      const bots = r
        // What code said for the bot in this run, such as the receipt of a teaching, is no answer.
        .prepare("SELECT count(*) AS n FROM messages WHERE run_id = ? AND role = 'bot' AND origin = 'agent'")
        .get([run.id]);
      const told = r
        .prepare(
          `SELECT DISTINCT json_extract(payload, '$.messageId') AS id FROM events
           WHERE thread_id = ? AND type = 'message.block' AND created_at >= ?
             AND json_extract(payload, '$.messageId') NOT IN (SELECT id FROM messages) ORDER BY seq`,
        )
        .all([run.threadId, run.createdAt]);
      return { written: Number(bots?.['n']), open: told.map((e) => String(e['id'])) };
    });
    for (const texts of answers) {
      // An answer and all its messages are written together.
      this.again();
      for (const text of texts) this.#settle(text);
      if (this.#parts.length > 0 && written >= this.#parts.length) written -= this.#parts.length;
      else {
        this.#parts.forEach((p, i) => (p.id = open[i] ?? p.id));
        open = open.slice(this.#parts.length);
        this.#store();
      }
    }
    this.again();
    this.#ids = open;
  }

  /** `held`: the block is finished, and nothing of it is stored before `end`. */
  text(index: number, piece: string, done: boolean, held = false): void {
    let block = this.#open.get(index);
    if (block === undefined) this.#open.set(index, (block = { text: '', told: 0, looked: 0, isClean: true }));
    block.text += piece;
    // One without a word in it is no block, and has no index.
    if (block.text.trim() !== '') this.#tell(block);
    if (!done) return;
    this.#open.delete(index);
    const settled = this.#settle(block.text);
    if (held) this.#held.push(...settled);
    else if (settled.length > 0) this.#write((t) => this.#append(t, settled));
  }
  #append(t: Tx, settled: readonly Settled[]): void {
    const { threadId } = this.#ctx.run;
    for (const payload of settled) t.append({ type: 'message.block', threadId, payload });
  }

  /** What was shown of the present message does not count; the next one takes its place. */
  again(): void {
    this.#open.clear();
    this.#parts = [];
    this.#held = [];
    this.#isLive = false;
  }
  /** The same, and it goes from every device at once: a refusal, or an answer that broke off. */
  restart(): void {
    const { threadId } = this.#ctx.run;
    if (this.#isLive) for (const messageId of this.#ids) this.#p.deltas()?.restart({ threadId, messageId });
    this.again();
  }

  /** The present answer is whole. */
  end(by?: AnsweredBy): void {
    for (const { text } of this.#open.values()) this.#settle(text);
    this.#store(by);
  }
  #store(by?: AnsweredBy): void {
    const [parts, held] = [this.#parts, this.#held];
    this.again();
    if (parts.length === 0) return;
    this.#ids = [];
    const { id: runId, threadId } = this.#ctx.run;
    this.#write((t) => {
      this.#append(t, held);
      for (const { id, blocks } of parts)
        t.putMessage({
          ...{ role: 'bot', source: 'bot', origin: 'agent', id, threadId, runId },
          blocks: blocks.map((b) => this.#mended(t, b)),
          ...(by === undefined ? {} : { answeredBy: by }),
        });
    });
  }

  /** The devices have shown the answer as it came; its message takes the place of that. */
  #mended(t: Tx, block: MessageBlock): MessageBlock {
    const { mended } = this.#p;
    return mended === undefined || block.type !== 'text'
      ? block
      : { ...block, text: mended(t, this.#ctx.run.id, block.text) };
  }

  /** A sentence written by code, in the place of an answer that did not come. */
  say(text: string): void {
    this.again();
    const id = this.#id(0);
    this.#ids = [];
    const { id: runId, threadId } = this.#ctx.run;
    const blocks: MessageBlock[] = [{ type: 'text', text }];
    this.#write((t) =>
      t.putMessage({ role: 'system', source: 'system', origin: 'system', id, threadId, runId, blocks }),
    );
  }

  /** The id of the n-th message of the present answer. */
  #id(n: number): string {
    return (this.#ids[n] ??= this.#p.newId('msg'));
  }
  #tell(block: OpenBlock): void {
    const { threadId } = this.#ctx.run;
    const from = block.told;
    const text = block.text.slice(from);
    block.told = block.text.length;
    if (text === '' || this.#p.isClosed?.(threadId) === true) return;
    const at = Math.max(0, this.#parts.length - 1);
    const blockIndex = this.#parts[at]?.blocks.length ?? 0;
    this.#isLive = true;
    const isClean = (): boolean => this.#isClean(block);
    this.#p.deltas()?.push({ threadId, messageId: this.#id(at), blockIndex, text, at: from, isClean });
  }
  /**
   * Whether nothing would be taken out of the block or put into it, whatever comes next. Once there was something, the
   * rest waits too. Where the block stops inside of what could still go, only this piece waits, and the next look begins
   * at the same place: words that were read aloud cannot be taken back.
   */
  #isClean(block: OpenBlock): boolean {
    if (block.isClean && block.looked < block.text.length) {
      const part = block.text.slice(block.text.lastIndexOf(' ', Math.max(0, block.looked - AGAIN)) + 1);
      block.isClean = this.#clean(part) === part;
      const { threadId } = this.#ctx.run;
      if (block.isClean && this.#p.redactor().stopsInside(part, { thread: threadId })) return false;
      block.looked = block.text.length;
    }
    return block.isClean;
  }
  #clean(text: string): string {
    const { id, threadId } = this.#ctx.run;
    const cited = this.#p.citations?.()?.render(id, text) ?? text;
    return this.#p.redactor().redact(cited, 'store', { thread: threadId }).text;
  }
  /**
   * Puts a finished text behind what is there, as blocks. Cleaning can make it longer, so it is cut afterwards, and
   * what is told now is the same as what the messages hold in the end. A new message begins before one is too large.
   */
  #settle(text: string): Settled[] {
    if (text.trim() === '') return [];
    return pieces(this.#clean(text), BLOCK).map((piece) => {
      const block: MessageBlock = { type: 'text', text: piece };
      const bytes = sizeOf(block);
      let part = this.#parts.at(-1);
      if (part === undefined || part.bytes + bytes > MESSAGE_BYTES)
        this.#parts.push((part = { id: this.#id(this.#parts.length), blocks: [], bytes: 0 }));
      part.blocks.push(block);
      part.bytes += bytes;
      return { messageId: part.id, blockIndex: part.blocks.length - 1, block };
    });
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
