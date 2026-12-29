import type { Tx } from '../store/index.ts';
import { XinuError } from '../errors.ts';
import type { Engine } from './engine.ts';
import { faultAt } from './fault.ts';
import { byOwner, findSpec, isClosedSpace, isOrdered, sentByEngine } from './registry.ts';
import { tryLater } from './retry.ts';
import { actionsWhere, findRun, isActive, readAction } from './rows.ts';
import { type Action, NotNow } from './types.ts';

const LEASE_SPARE_MS = 30_000;

/**
 * What no run sends (rule 8, third row): what the owner approved, as a draft's send or what outlived its run, and a draft that
 * is allowed without them and has waited for their word.
 */
export class OwnerDispatch {
  readonly #e: Engine;
  /** Those this process is sending now, or will try again in a while. */
  readonly #now = new Set<string>();
  /** How often in a row one could not be sent and stayed due. */
  readonly #failed = new Map<string, number>();

  constructor(e: Engine) {
    this.#e = e;
  }

  /** Sends what is due and waits for the end of the next undo time. */
  pass(): void {
    const e = this.#e;
    const now = e.clock.now();
    let next: number | null = null;
    for (const a of e.store.readTx((r) => approvedForNoRun(r).filter((x) => this.#isOurs(r, x)))) {
      if (this.#now.has(a.id) || this.#isClosed(a)) continue;
      if (sentByEngine(a)) {
        if (a.undoUntil === undefined) continue; // held, until "Send now"
        if (a.undoUntil > now) {
          next = Math.min(next ?? Infinity, a.undoUntil);
          continue;
        }
      }
      this.#now.add(a.id);
      void this.#send(a)
        .catch((error: unknown) => {
          // Its card says what it waits for.
          if (error instanceof NotNow) return;
          const known = error instanceof XinuError ? { code: error.code } : {};
          e.log.error('engine.owner_dispatch', error, { action: a.id, ...known });
        })
        .finally(() => this.#after(a.id));
    }
    e.wakes.set('undo', next, () => e.queue.pulse());
  }

  /** One that is still due would be tried again at once, and again: nothing about it could be written. It waits. */
  #after(id: string): void {
    const again = (): void => {
      this.#now.delete(id);
      this.#e.queue.pulse();
    };
    if (!this.#stillDue(id)) {
      this.#failed.delete(id);
      return again();
    }
    const failed = this.#failed.get(id) ?? 0;
    this.#failed.set(id, failed + 1);
    tryLater(this.#e, `send:${id}`, failed, again);
  }

  #stillDue(id: string): boolean {
    try {
      const a = this.#e.store.readTx((r) => readAction(r, id));
      if (a.state !== 'approved') return false;
      return !sentByEngine(a) || (a.undoUntil !== undefined && a.undoUntil <= this.#e.clock.now());
    } catch (error) {
      this.#e.log.error('engine.owner_dispatch', error, { action: id });
      return true;
    }
  }

  #isClosed(a: Action): boolean {
    const run = this.#e.store.readTx((r) => findRun(r, a.runId));
    return run !== null && isClosedSpace(run.space);
  }
  #isOurs(r: Pick<Tx, 'prepare'>, a: Action): boolean {
    if (sentByEngine(a)) return true;
    const run = findRun(r, a.runId);
    return run === null || !isActive(run.state);
  }

  async #send(a: Action): Promise<void> {
    const e = this.#e;
    const spec = findSpec(a.tool, a.operation);
    if (spec?.run === undefined) {
      // Only its run knew how to do it, and that is over.
      e.store.tx((t) => {
        if (readAction(t, a.id).state === 'approved') e.effects.holdBack(t, a);
      });
      return;
    }
    const ttl = spec.timeoutMs + LEASE_SPARE_MS;
    FAULT: await faultAt('before_action_lease_commit');
    const lease = e.store.tx((t) =>
      readAction(t, a.id).state === 'approved' ? e.fence.takeAction(t, a.id, ttl) : null,
    );
    FAULT: await faultAt('after_action_lease_commit');
    if (lease === null) return;
    try {
      await e.effects.dispatchOwned(a.id, lease, spec);
    } finally {
      try {
        e.fence.dropAction(lease);
      } catch (error) {
        e.log.error('engine.action_lease', error, { action: a.id });
      }
    }
  }
}

/**
 * The engine sends what the owner approved or ordered. Of other sends it takes only drafts released after the owner
 * said who writes, due at creation. A bot's own send with an undo time stays with its run and ends with it (R-667).
 */
export const approvedForNoRun = (r: Pick<Tx, 'prepare'>): Action[] =>
  actionsWhere(
    r,
    "state = 'approved' AND (authorised_by GLOB 'approval:*' OR authorised_by GLOB 'answer:*' OR undo_until IS NOT NULL)",
  ).filter((a) => byOwner(a) || isOrdered(a) || (a.undoUntil !== undefined && a.undoUntil <= a.createdAt));

// A pause holds every send. A restart leaves the undo time on work already ordered in the app.
export function holdAll(e: Engine, t: Tx, why: 'pause' | 'restart' = 'pause'): void {
  for (const a of approvedForNoRun(t)) {
    if (why === 'restart' && isOrdered(a)) continue;
    const run = findRun(t, a.runId);
    if (sentByEngine(a) || run === null || !isActive(run.state)) e.effects.holdBack(t, a);
  }
}
