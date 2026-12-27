import { defineFaultPoints, fault } from '../engine/fault.ts';
import type { Attempt, Attempts, Passed } from './attempt.ts';
import { type Claim, claims } from './choice.ts';
import { ConnectionError } from './oauth.ts';
import type { Parts } from './parts.ts';
import type { Removals } from './remove.ts';
import { rowOf, stillHolds } from './rows.ts';
import type { Taking } from './take.ts';
import type { SignInAnswer } from './types.ts';

FAULT: defineFaultPoints('connections.transfer', [...['transferred']]);

/** Brings a connection into another space, so that at every moment one of the two works. */
export class Transfer {
  readonly #p: Parts;
  readonly #removals: Removals;
  readonly #attempts: Attempts;
  readonly #taking: Taking;

  constructor(p: Parts, o: { removals: Removals; attempts: Attempts; taking: Taking }) {
    this.#p = p;
    [this.#removals, this.#attempts, this.#taking] = [o.removals, o.attempts, o.taking];
  }

  /** The same person is connected in the other space: that connection ends as this one begins (rule 49, "Transfer"). */
  async to(attempt: Attempt, x: Passed, claim: Extract<Claim, { kind: 'elsewhere' }>): Promise<SignInAnswer> {
    const { rootId } = attempt;
    // The one that works goes on until the owner has signed for this one.
    if (await this.#taking.waits(rootId)) return this.#taking.stage(attempt, { ...x, from: claim });
    const back = await this.#p.bundles.add(rootId, x.slot, x.registration, {
      inForce: () => this.#taking.inForceNow(rootId),
      commit: (n) =>
        this.#p.store().tx((t) => {
          this.#taking.still(t, attempt);
          if (!stillHolds(t, claim.stamp)) return null;
          this.#removals.end(t, rowOf(t, claim.holder), true);
          return this.#taking.inForce(t, attempt, x, n);
        }),
    });
    if (back === null) {
      // The other connection was paused or signed in again while the owner thought, so it is asked again.
      const fresh = this.#p.store().readTx((r) => claims(r, rowOf(r, rootId), x.identity, x.key));
      if (fresh.kind === 'refused') throw new ConnectionError('already_connected', fresh.details);
      if (fresh.kind === 'clear') return this.#taking.take(attempt, x);
      this.#attempts.again(attempt);
      return this.#attempts.ask(attempt, x, fresh);
    }
    FAULT: fault('transferred');
    this.#removals.begin(claim.holder);
    return this.#taking.done(attempt, x, back);
  }
}
