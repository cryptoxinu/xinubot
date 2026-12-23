import type { Tx } from '../store/index.ts';
import { XinuError } from '../errors.ts';
import type { Engine } from './engine.ts';
import { faultAt } from './fault.ts';
import { findSpec, sentByEngine } from './registry.ts';
import { actionsWhere, findRun, isActive, readAction } from './rows.ts';
import type { Action } from './types.ts';

const LEASE_SPARE_MS = 30_000;

/** What the owner approved and no run sends (rule 8, third row): a draft's send, and what outlived its run. */
export class OwnerDispatch {
  readonly #e: Engine;
  /** Those this process is sending now. */
  readonly #now = new Set<string>();

  constructor(e: Engine) {
    this.#e = e;
  }

  /** Sends what is due and waits for the end of the next undo time. */
  pass(): void {
    const e = this.#e;
    const now = e.clock.now();
    let next: number | null = null;
    for (const a of e.store.readTx((r) => approvedByOwner(r).filter((x) => this.#isOurs(r, x)))) {
      if (this.#now.has(a.id)) continue;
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
          const known = error instanceof XinuError ? { code: error.code } : {};
          e.log.error('engine.owner_dispatch', error, { action: a.id, ...known });
        })
        .finally(() => {
          this.#now.delete(a.id);
          e.queue.pulse();
        });
    }
    e.wakes.set('undo', next, () => e.queue.pulse());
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
      e.store.tx((t) => e.fence.dropAction(t, lease));
    }
  }
}

const approvedByOwner = (r: Pick<Tx, 'prepare'>): Action[] =>
  actionsWhere(r, "state = 'approved' AND authorised_by GLOB 'approval:*'");

/** Takes the undo time of every send that waits, so that a pause or a start sends nothing by itself (rule 32). */
export function holdAll(e: Engine, t: Tx): void {
  for (const a of approvedByOwner(t)) {
    const run = findRun(t, a.runId);
    if (sentByEngine(a) || run === null || !isActive(run.state)) e.effects.holdBack(t, a);
  }
}
