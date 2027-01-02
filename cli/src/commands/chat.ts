import { createInterface } from 'node:readline';
import type { EventFrame, JsonObject, MessageBlock, RunState } from '@xinu/proto';
import type { Client } from '../client.ts';
import type { Output } from '../io.ts';
import { follow, present } from '../stream.ts';
import { cardLine } from './cards.ts';
import { sendText, wordsOf } from './talk.ts';

const GOING: readonly RunState[] = ['queued', 'running', 'needs_owner'];

/** Prints what is written to a thread, the live text of a block first and its end from the stored block. */
class Transcript {
  readonly #out: Output;
  readonly #threadId: string;
  readonly #deviceId: string;
  /** The live text of each block that is not finished. */
  readonly #printed = new Map<string, string>();
  /** The finished blocks of each message that is not. The message then brings them all once more. */
  readonly #done = new Map<string, Set<number>>();
  readonly #runs = new Set<string>();
  readonly #ended = new Set<string>();
  readonly #idle: () => void;

  constructor(out: Output, threadId: string, deviceId: string, idle: () => void) {
    this.#deviceId = deviceId;
    this.#out = out;
    this.#threadId = threadId;
    this.#idle = idle;
  }

  get run(): string | null {
    return [...this.#runs].at(-1) ?? null;
  }

  /** The daemon says so to who sent a message, before or after the stream does. */
  began(runId: string): void {
    if (!this.#ended.has(runId)) this.#runs.add(runId);
  }

  /** What was missed is not known, so nothing is waited for. */
  forget(): void {
    this.#runs.clear();
    this.#printed.clear();
    this.#done.clear();
    this.#idle();
  }

  frame(f: JsonObject): void {
    if (f['threadId'] !== this.#threadId) return;
    if (this.#out.json) this.#out.put(f, '');
    if (f['type'] === 'message.delta') {
      const { messageId, blockIndex, text, restart } = f['payload'] as {
        messageId: string;
        blockIndex: number;
        text: string;
        restart?: boolean;
      };
      if (restart === true) {
        this.#takeBack(messageId);
        return;
      }
      const key = `${messageId} ${blockIndex}`;
      this.#printed.set(key, (this.#printed.get(key) ?? '') + text);
      this.#out.part(text);
      return;
    }
    this.#event(f as unknown as EventFrame);
  }

  /** What stands in a terminal stays there, so it is said that it no longer counts. */
  #takeBack(messageId: string): void {
    const keys = [...this.#printed.keys()].filter((k) => k.startsWith(`${messageId} `));
    for (const k of keys) this.#printed.delete(k);
    if (keys.length > 0) this.#out.part('\n(taken back)\n');
  }

  /** Prints what is still missing of a block, once. */
  #finish(messageId: string, index: number, block: MessageBlock): void {
    const done = this.#done.get(messageId) ?? new Set();
    if (done.has(index)) return;
    this.#done.set(messageId, done.add(index));
    const key = `${messageId} ${index}`;
    const before = this.#printed.get(key) ?? '';
    this.#printed.delete(key);
    const whole = wordsOf([block]);
    // Text that came before this program joined, or that changed at the end, is printed anew.
    if (whole.startsWith(before)) this.#out.say(whole.slice(before.length));
    else this.#out.say(`\n${whole}`);
  }

  #event(e: EventFrame): void {
    if (e.type === 'message.created') {
      const { id, role, blocks, deviceId } = e.payload.message;
      if (role === 'owner') {
        if (deviceId !== this.#deviceId) this.#out.say(`you, elsewhere: ${wordsOf(blocks)}`);
        return;
      }
      for (const [i, block] of blocks.entries()) this.#finish(id, i, block);
      // One that begins without blocks gets them later.
      if (blocks.length > 0) this.#done.delete(id);
    } else if (e.type === 'message.block') {
      const { messageId, blockIndex, block } = e.payload;
      this.#finish(messageId, blockIndex, block);
    } else if (e.type === 'run.state') {
      const { runId, state, reason } = e.payload;
      if (GOING.includes(state)) this.#runs.add(runId);
      else {
        this.#ended.add(runId);
        if (!this.#runs.delete(runId)) return;
        if (state !== 'succeeded' && state !== 'nothing_to_do') this.#out.say(`(${reason ?? state})`);
        if (this.#runs.size === 0) this.#idle();
      }
    } else if (e.type === 'card.created') this.#out.say(cardLine(e.payload.card));
  }
}

/**
 * Lines in, text out, over any number of connections. Ctrl-C cancels the run at work, or ends the program when there is
 * none. At the end of the input it waits for the last run.
 */
export async function chat(client: Client, out: Output, threadId: string): Promise<void> {
  // A thread that is not there is refused now and not after the first line.
  await client.get(`/threads/${encodeURIComponent(threadId)}/events?limit=1`);
  const at = await present(client);
  const stop = new AbortController();
  let ended = false;
  let sending = 0;
  const maybeStop = (): void => {
    if (ended && sending === 0 && transcript.run === null) stop.abort();
  };
  const transcript = new Transcript(out, threadId, client.pairing.deviceId, maybeStop);
  let error: unknown = null;
  const guard = (work: Promise<unknown>): void => {
    work.catch((e: unknown) => {
      error ??= e;
      stop.abort();
    });
  };

  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  // One after another, so that they arrive in the order they were written.
  let last: Promise<void> = Promise.resolve();
  lines.on('line', (line) => {
    if (line.trim() === '') return;
    sending++;
    last = last.then(async () => {
      const { messageId, runId, seq } = await sendText(client, threadId, line);
      transcript.began(runId);
      if (out.json) out.put({ sent: { messageId, runId, seq } }, '');
      sending--;
    });
    guard(last);
  });
  lines.on('close', () => {
    ended = true;
    guard(last.then(maybeStop));
  });
  const interrupt = (): void => {
    const { run } = transcript;
    if (run === null) stop.abort();
    else guard(client.change(`/runs/${encodeURIComponent(run)}/cancel`));
  };
  process.on('SIGINT', interrupt);

  try {
    await follow(
      client,
      at,
      {
        frame(f) {
          transcript.frame(f);
        },
        link(open) {
          if (!open && !stop.signal.aborted) out.say('(the connection is lost, trying again)');
        },
        jumped() {
          out.say(`(too much happened meanwhile. Read it with: xinu read ${threadId})`);
          transcript.forget();
        },
      },
      stop.signal,
    );
  } finally {
    process.off('SIGINT', interrupt);
    lines.close();
  }
  if (error !== null) throw error as Error;
}
