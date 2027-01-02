import type { Json, RouteId } from '@xinu/proto';
import { withDeadline } from './clock.ts';
import { defineFaultPoints, fault } from './engine/fault.ts';
import { XinuError } from './errors.ts';
import type { CallContext, Clock } from './ports.ts';
import { Registry } from './registry.ts';
import type { ClientOp, OpAnswer, Store, Tx } from './store/index.ts';

/** What the gateway hands to a handler as `q`, checked against the schema of the route. */
export interface RouteInput<B = unknown, Q = unknown> {
  params: Readonly<Record<string, string>>;
  query: Q;
  body: B;
}

export interface RouteHandler<Q, R> {
  /** Slow work before the transaction. */
  prepare?(q: Q, c: CallContext): Promise<unknown>;
  /** Takes back what `prepare` did when the transaction did not commit. `again`: with this error `again` is asked next. */
  undo?(prepared: unknown, c: CallContext, again?: unknown): Promise<void> | void;
  /**
   * Prepares once more after a transaction that this error ended, for a handler that knows what to do better. Null: the
   * error stands. `prepared`: what the try that failed was made with.
   */
  again?(e: unknown, q: Q, c: CallContext, prepared: unknown): Promise<unknown> | null;
  /**
   * What the client gets when no try could be stored and what it asked for stands all the same, as a pause does on a full
   * disk. Null: it does not stand, and the error goes out. Nothing remembers this answer, so a repeat asks anew.
   */
  unstored?(e: unknown, c: CallContext): { status: number; response: R } | null;
  /** What the client gets for a stored response, at the first answer and at each repeat. It only reads. */
  present?(t: Tx, r: R, c: CallContext): Json;
  /** After the commit. The answer waits for it, a repeated one too, so it does nothing when its work is done. */
  after?(r: R, c: CallContext): Promise<void> | void;
  /** So long the answer waits for `after`, when ten seconds are too few. */
  afterMs?: number;
  /** For a mutation this runs inside `runOp`. */
  handle(t: Tx, q: Q, c: CallContext, prepared: unknown): { status: number; response: R; blind?: boolean };
}
/** How often one request is prepared. */
const TRIES = 3;

const AFTER_MS = 10_000;
FAULT: defineFaultPoints('routes', ['before_accept_commit', 'after_accept_commit']);

/** What the gateway (L02) serves. */
export const routes = new Registry<RouteId, RouteHandler<unknown, unknown>>('route');

/** Hands over the handler of a route, in `wire` only. */
export function mount<Q extends RouteInput, R>(route: RouteId, h: RouteHandler<Q, R>): void {
  routes.add(route, h);
}

type Need = (module: string) => Promise<'ready' | 'off'>;
/** Waits for a module that a request needs, and refuses the request when it is off (R-101). */
export async function started(need: Need, module: string): Promise<void> {
  if ((await need(module)) === 'off') throw switchedOff(module);
}
export const switchedOff = (module: string): XinuError =>
  new XinuError('tool_failed', `${module} is switched off`);

/** Answers mutations: each operation once, and none before the work after its commit has ended (R-010). */
export class Mutations {
  readonly #store: Store;
  readonly #clock: Clock;
  readonly #need: Need;
  readonly #after = new Map<string, Promise<void>>();

  constructor(o: { store: Store; clock: Clock; need: Need }) {
    this.#store = o.store;
    this.#clock = o.clock;
    this.#need = o.need;
  }

  /** `first` runs in the transaction before the handler and `last` after it, and neither for a repeat. */
  async answer(
    op: ClientOp,
    q: unknown,
    c: CallContext,
    { first, last }: { first?: (t: Tx) => void; last?: (t: Tx, response: Json) => void } = {},
  ): Promise<OpAnswer & { repeated: boolean }> {
    const h = routes.get(op.route);
    const module = routes.moduleOf(op.route);
    if (h === undefined || module === null) throw new XinuError('not_found', 'no such route');
    // A stored answer needs no module, unless there is work after the commit to finish.
    const before = this.#store.findOp(op);
    if (before === null || h.after !== undefined) await started(this.#need, module);
    let prepared = before === null ? await h.prepare?.(q, c) : undefined;
    let answer: (OpAnswer & { repeated: boolean }) | null = null;
    for (let tries = 1; answer === null; tries++) {
      FAULT: fault('before_accept_commit');
      try {
        answer = this.#store.runOp(op, (t) => {
          first?.(t);
          const { status, response, blind = false } = h.handle(t, q, c, prepared);
          last?.(t, response as Json);
          return { status, response: response as Json, blind };
        });
      } catch (e) {
        if (before !== null) throw e;
        await h.undo?.(prepared, c, tries < TRIES ? e : undefined);
        const next = tries < TRIES ? (h.again?.(e, q, c, prepared) ?? null) : null;
        if (next === null) {
          const stands = h.unstored?.(e, c) ?? null;
          if (stands === null) throw e;
          return { status: stands.status, response: stands.response as Json, blind: false, repeated: false };
        }
        prepared = await next;
      }
    }
    FAULT: fault('after_accept_commit');
    // Another request with the same id was first, so what this one prepared is used by nobody.
    if (answer.repeated && before === null) await h.undo?.(prepared, c);
    if (h.after !== undefined) await this.#finish(op, () => h.after?.(answer.response, c), h.afterMs);
    return answer;
  }

  /** One run at a time for each operation: a repeat joins the one under way. */
  #finish(op: ClientOp, after: () => Promise<void> | void, ms = AFTER_MS): Promise<void> {
    const key = JSON.stringify([op.deviceId, op.clientOpId]);
    let run = this.#after.get(key);
    if (run === undefined) {
      run = (async () => after())().finally(() => this.#after.delete(key));
      this.#after.set(key, run);
    }
    return withDeadline(
      this.#clock,
      ms,
      run,
      () => new XinuError('timeout', 'accepted, but not finished yet'),
    );
  }
}
