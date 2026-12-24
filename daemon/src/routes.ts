import type { Json, RouteId } from '@xinu/proto';
import { withDeadline } from './clock.ts';
import { defineFaultPoints, fault } from './engine/fault.ts';
import { XinuError } from './errors.ts';
import type { CallContext, Clock } from './ports.ts';
import { Registry } from './registry.ts';
import type { ClientOp, OpAnswer, Store, Tx } from './store/index.ts';

export interface RouteHandler<Q, R> {
  /** Slow work before the transaction. */
  prepare?(q: Q, c: CallContext): Promise<unknown>;
  /** After the commit. The answer waits for it, a repeated one too, so it does nothing when its work is done. */
  after?(r: R, c: CallContext): Promise<void> | void;
  /** For a mutation this runs inside `runOp`. */
  handle(t: Tx, q: Q, c: CallContext, prepared: unknown): { status: number; response: R };
}

const AFTER_MS = 10_000;
FAULT: defineFaultPoints('routes', ['before_accept_commit', 'after_accept_commit']);

/** What the gateway (L02) serves. */
export const routes = new Registry<RouteId, RouteHandler<unknown, unknown>>('route');

/** Hands over the handler of a route, in `wire` only. */
export function mount<Q, R>(route: RouteId, h: RouteHandler<Q, R>): void {
  routes.add(route, h);
}

/** Answers mutations: each operation once, and none before the work after its commit has ended (R-010). */
export class Mutations {
  readonly #store: Store;
  readonly #clock: Clock;
  readonly #need: (module: string) => Promise<'ready' | 'off'>;
  readonly #after = new Map<string, Promise<void>>();

  constructor(o: { store: Store; clock: Clock; need: (module: string) => Promise<'ready' | 'off'> }) {
    this.#store = o.store;
    this.#clock = o.clock;
    this.#need = o.need;
  }

  async answer(op: ClientOp, q: unknown, c: CallContext): Promise<OpAnswer & { repeated: boolean }> {
    const h = routes.get(op.route);
    const module = routes.moduleOf(op.route);
    if (h === undefined || module === null) throw new XinuError('not_found', 'no such route');
    // A stored answer needs no module, unless there is work after the commit to finish.
    const before = this.#store.findOp(op);
    if ((before === null || h.after !== undefined) && (await this.#need(module)) === 'off')
      throw new XinuError('tool_failed', `${module} is switched off`);
    const prepared = before === null ? await h.prepare?.(q, c) : undefined;
    FAULT: fault('before_accept_commit');
    const answer = this.#store.runOp(op, (t) => {
      const { status, response } = h.handle(t, q, c, prepared);
      return { status, response: response as Json };
    });
    FAULT: fault('after_accept_commit');
    if (h.after !== undefined) await this.#finish(op, () => h.after?.(answer.response, c));
    return answer;
  }

  /** One run at a time for each operation: a repeat joins the one under way. */
  #finish(op: ClientOp, after: () => Promise<void> | void): Promise<void> {
    const key = JSON.stringify([op.deviceId, op.clientOpId]);
    let run = this.#after.get(key);
    if (run === undefined) {
      run = (async () => after())().finally(() => this.#after.delete(key));
      this.#after.set(key, run);
    }
    return withDeadline(
      this.#clock,
      AFTER_MS,
      run,
      () => new XinuError('timeout', 'accepted, but not finished yet'),
    );
  }
}
