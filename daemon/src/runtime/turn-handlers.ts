import { withDeadline } from '../clock.ts';
import { LeaseLost, type Run, type RunContext } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import { Registry } from '../registry.ts';
import type { Store, Tx } from '../store/index.ts';
import { ownMessage } from './input.ts';

/** How long an answer is waited for. One that is there is used, however long the computer stood still before it. */
export const HANDLER_MS = 200;

type Reader = Pick<Tx, 'prepare'>;

/** The message with which the owner started a run: only what they typed or spoke themselves. */
export interface FirstMessage {
  id: string;
  words: string;
  threadId: string;
  runId: string;
  bot: string;
  space: string;
}
export interface HandlerContext {
  /** Fires when the time is over or the run is stopped. */
  signal: AbortSignal;
  read<T>(fn: (r: Reader) => T): T;
}
/**
 * `pass`, or what to write. `handled` runs in the transaction that ends the run, so both are there or neither. It puts
 * at least one card with the `runId` of the message, and nothing in it waits. What it throws counts as `pass`.
 */
export type HandlerAnswer = 'pass' | { handled: (t: Tx) => undefined };
/** Code that ships in `xinud`. Outside `handled` it writes nothing. */
export type TurnHandler = (m: FirstMessage, ctx: HandlerContext) => HandlerAnswer | Promise<HandlerAnswer>;

const handlers = new Registry<string, { order: number; handler: TurnHandler }>('turn handler');

/** In `wire` only. The lowest `order` is asked first; of two with the same one, the first by name. */
export function registerTurnHandler(name: string, order: number, handler: TurnHandler): void {
  handlers.add(name, { order, handler });
}

const inOrder = (): { name: string; order: number; handler: TurnHandler }[] =>
  handlers
    .keys()
    .flatMap((name) => {
      const entry = handlers.get(name);
      return entry === undefined ? [] : [{ name, ...entry }];
    })
    .sort((a, b) => a.order - b.order || (a.name < b.name ? -1 : 1));

/** What code can answer without a model is answered before the first request of a run (R-445). */
export class TurnHandlers {
  readonly #p: { clock: Clock; log: () => Logger; store: () => Store };

  constructor(p: { clock: Clock; log: () => Logger; store: () => Store }) {
    this.#p = p;
  }

  /** True: a handler has answered, and the run has ended. */
  async first(ctx: RunContext): Promise<boolean> {
    const all = inOrder();
    if (all.length === 0 || !isOwners(ctx.run)) return false;
    const found = this.#p.store().readTx((r) => ownMessage(r, ctx.run));
    if (found === null) return false;
    const { id: runId, threadId, bot, space } = ctx.run;
    const message = { id: found.id, words: found.words, threadId, runId, bot, space };
    for (const { name, handler } of all) {
      const ask = (signal: AbortSignal): HandlerAnswer | Promise<HandlerAnswer> =>
        handler(message, { signal, read: (fn) => this.#p.store().readTx(fn) });
      if (await this.#ask(name, ask, found.seq, ctx)) return true;
    }
    return false;
  }

  async #ask(
    name: string,
    ask: (signal: AbortSignal) => HandlerAnswer | Promise<HandlerAnswer>,
    readTo: number,
    ctx: RunContext,
  ): Promise<boolean> {
    const { clock, log } = this.#p;
    const began = clock.elapsed();
    const over = new AbortController();
    const late = (): Error => new XinuError('timeout', `it took more than ${HANDLER_MS} ms`);
    try {
      const work = Promise.try(ask, AbortSignal.any([ctx.signal, over.signal]));
      const answer = await withDeadline(clock, HANDLER_MS, work, late);
      if (answer === 'pass') return false;
      ctx.endHandled({ by: name, readTo }, (t) => {
        // The type says so, but an async function can still get here, and what it writes later would be lost.
        const more: unknown = answer.handled(t);
        if (more !== undefined) throw new XinuError('conflict', 'a handler writes in one go');
        const card = t.prepare('SELECT 1 AS n FROM cards WHERE run_id = ? LIMIT 1').get([ctx.run.id]);
        if (card === undefined) throw new XinuError('conflict', 'a handler that answers shows a card');
      });
      const ms = Math.round(clock.elapsed() - began);
      if (ms > HANDLER_MS) log().info('runtime.handler_slow', { run: ctx.run.id, handler: name, ms });
      return true;
    } catch (e) {
      if (e instanceof LeaseLost || ctx.signal.aborted) throw new LeaseLost();
      log().error('runtime.handler', e, { run: ctx.run.id, handler: name });
      return false;
    } finally {
      over.abort();
    }
  }
}

const isOwners = (r: Run): boolean =>
  r.source === 'owner' && r.attended && r.parentId === undefined && r.automation === undefined;
