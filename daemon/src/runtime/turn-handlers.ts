import { withDeadline } from '../clock.ts';
import { isOwnersTurn } from '../engine/rows.ts';
import { LeaseLost, type RunContext } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import { Registry } from '../registry.ts';
import type { Store, Tx } from '../store/index.ts';
import { ownMessage } from './input.ts';

/** How long an answer is waited for. One that is there is used, however long the computer stood still before it. */
export const HANDLER_MS = 200;
/** The most that a handler may ask for, which writes up what the owner has said before a model answers (R-371). */
const LONGEST_MS = 5_000;

type Reader = Pick<Tx, 'prepare'>;

/** The message with which the owner started a run: only what they typed or spoke themselves. */
export interface FirstMessage {
  id: string;
  words: string;
  threadId: string;
  runId: string;
  bot: string;
  space: string;
  /** Files came with it. Only a handler that has asked for such messages is given one. */
  hasFile?: true;
  /** The files of the pictures that came with it, when nothing else did. */
  pictures?: readonly string[];
}
export interface HandlerContext {
  /** Fires when the time is over or the run is stopped. */
  signal: AbortSignal;
  read<T>(fn: (r: Reader) => T): T;
}
/**
 * `pass`, or what to write. `handled` runs in the transaction that ends the run, so both are there or neither. It puts
 * at least one card or one message of the bot with the `runId` of the message, or begins a run that answers in its
 * place, and nothing in it waits. `also` writes too, and the run goes on with what else was asked. What either throws
 * counts as `pass`.
 */
export type HandlerAnswer = 'pass' | { handled: (t: Tx) => undefined } | { also: (t: Tx) => undefined };
/** Code that ships in `xinud`. Outside `handled` it writes nothing. */
export type TurnHandler = (m: FirstMessage, ctx: HandlerContext) => HandlerAnswer | Promise<HandlerAnswer>;

interface Entry {
  order: number;
  handler: TurnHandler;
  ms: number;
  files: boolean;
  pictures: boolean;
}
const handlers = new Registry<string, Entry>('turn handler');

/**
 * In `wire` only. The lowest `order` is asked first. Each has a number of its own, given by a ruling (R-509, R-527).
 * `files`: it is asked about a message with files too. `pictures`: it is asked about the messages that bring pictures and
 * no other file, and about none without. The others hear nothing of a message with files.
 */
export function registerTurnHandler(
  name: string,
  order: number,
  handler: TurnHandler,
  {
    ms = HANDLER_MS,
    files = false,
    pictures = false,
  }: { ms?: number; files?: boolean; pictures?: boolean } = {},
): void {
  if (ms > LONGEST_MS) throw new XinuError('invalid_argument', `${name} may take ${LONGEST_MS} ms at most`);
  const there = handlers.keys().find((k) => k !== name && handlers.get(k)?.order === order);
  if (there !== undefined)
    throw new XinuError('conflict', `${name} and ${there} cannot both answer at ${order}`, { order });
  handlers.add(name, { order, handler, ms, files, pictures });
}

const inOrder = (): (Entry & { name: string })[] =>
  handlers
    .keys()
    .flatMap((name) => {
      const entry = handlers.get(name);
      return entry === undefined ? [] : [{ name, ...entry }];
    })
    .sort((a, b) => a.order - b.order);

/** What code can answer without a model is answered before the first request of a run (R-445). */
export class TurnHandlers {
  readonly #p: { clock: Clock; log: () => Logger; store: () => Store };

  constructor(p: { clock: Clock; log: () => Logger; store: () => Store }) {
    this.#p = p;
  }

  /** True: a handler has answered, and the run has ended. */
  async first(ctx: RunContext): Promise<boolean> {
    const all = inOrder();
    if (all.length === 0 || !isOwnersTurn(ctx.run)) return false;
    const found = this.#p.store().readTx((r) => ownMessage(r, ctx.run));
    if (found === null) return false;
    const { id: runId, threadId, bot, space } = ctx.run;
    const { id, words, hasFile, pictures } = found;
    const hasPictures = pictures.length > 0;
    const message = {
      ...{ id, words, threadId, runId, bot, space },
      ...(hasFile ? { hasFile } : {}),
      ...(hasPictures ? { pictures } : {}),
    };
    for (const { name, handler, ms, files, pictures: wantsPictures } of all) {
      const isFor = hasFile ? files || (wantsPictures && hasPictures) : !wantsPictures;
      if (!isFor) continue;
      const ask = (signal: AbortSignal): HandlerAnswer | Promise<HandlerAnswer> =>
        handler(message, { signal, read: (fn) => this.#p.store().readTx(fn) });
      if (await this.#ask({ name, ms, readTo: found.seq }, ask, ctx)) return true;
    }
    return false;
  }

  async #ask(
    { name, ms, readTo }: { name: string; ms: number; readTo: number },
    ask: (signal: AbortSignal) => HandlerAnswer | Promise<HandlerAnswer>,
    ctx: RunContext,
  ): Promise<boolean> {
    const { clock, log } = this.#p;
    const began = clock.elapsed();
    const over = new AbortController();
    const late = (): Error => new XinuError('timeout', `it took more than ${ms} ms`);
    try {
      const work = Promise.try(ask, AbortSignal.any([ctx.signal, over.signal]));
      const answer = await withDeadline(clock, ms, work, late);
      if (answer === 'pass') return false;
      const write = (t: Tx): void => {
        // The type says so, but an async function can still get here, and what it writes later would be lost.
        const more: unknown = 'also' in answer ? answer.also(t) : answer.handled(t);
        if (more !== undefined) throw new XinuError('conflict', 'a handler writes in one go');
      };
      if ('also' in answer) ctx.commit(write);
      else
        ctx.endHandled({ by: name, readTo }, (t) => {
          write(t);
          if (!isAnswered(t, ctx.run.id))
            throw new XinuError(
              'conflict',
              'a handler that answers shows something, or somebody else answers',
            );
        });
      const took = Math.round(clock.elapsed() - began);
      if (took > ms) log().info('runtime.handler_slow', { run: ctx.run.id, handler: name, ms: took });
      return !('also' in answer);
    } catch (e) {
      if (e instanceof LeaseLost || ctx.signal.aborted) throw new LeaseLost();
      log().error('runtime.handler', e, { run: ctx.run.id, handler: name });
      return false;
    } finally {
      over.abort();
    }
  }
}

const isAnswered = (t: Tx, runId: string): boolean =>
  t
    .prepare(
      `SELECT 1 AS n FROM cards WHERE run_id = ?1
       UNION SELECT 1 FROM messages WHERE run_id = ?1 AND role = 'bot'
       UNION SELECT 1 FROM runs WHERE parent_id = ?1 LIMIT 1`,
    )
    .get([runId]) !== undefined;
