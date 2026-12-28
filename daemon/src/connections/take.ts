import { defineFaultPoints, fault } from '../engine/fault.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import type { Attempt, Attempts, Passed, Staged } from './attempt.ts';
import { untyped } from './bundle.ts';
import { family } from './cards.ts';
import type { Health } from './health.ts';
import { plain } from './identity.ts';
import { ConnectionError } from './oauth.ts';
import type { Parts } from './parts.ts';
import { allGuards, descriptorNamed, descriptorNow, descriptorOf } from './registry.ts';
import { type Access, deadlinesOf, draftOf } from './renewal.ts';
import { changeRow, findRow, holderOf, partRows, rowOf, stateOf, stillHolds } from './rows.ts';
import type { Account, ConnectionReason, SignInAnswer, Use } from './types.ts';

FAULT: defineFaultPoints('connections.take', [...['in_force']]);

/** Why no account of this service may be let in now, or null. A model provider is never held back (rule 4), nor is an open service. */
export function heldBack(space: string, service: string): ConnectionReason | null {
  // What nobody describes is held to be an account like any other.
  const known = descriptorNamed(service);
  const d = { id: service, group: known?.group ?? ('other' as const) };
  if (d.group === 'models' || known?.isOpen === true) return null;
  for (const g of allGuards()) {
    const reason = g(space, d);
    if (reason !== null) return reason;
  }
  return null;
}

/** Puts access that has passed in force, beside what was there (rule 49). */
export class Taking {
  readonly #p: Parts;
  readonly #access: Access;
  readonly #health: Health;
  readonly #attempts: Attempts;

  constructor(p: Parts, o: { access: Access; health: Health; attempts: Attempts }) {
    this.#p = p;
    [this.#access, this.#health, this.#attempts] = [o.access, o.health, o.attempts];
  }

  /** Refuses in words that the app knows. */
  guard(space: string, service: string): void {
    const reason = heldBack(space, service);
    if (reason !== null) throw new ConnectionError(reason);
  }

  /** Whether the owner has yet to sign for this service. Then nothing of a first sign-in is stored (L36 rule 34). */
  async waits(rootId: string): Promise<boolean> {
    const root = this.#p.store().readTx((r) => rowOf(r, rootId));
    return stateOf(root).inForce === 0 && (await descriptorOf(root))?.isUnsigned?.(root) === true;
  }
  /** Keeps new access in memory for the signature. The row says whose it is and what it has read, for the sheet. */
  async stage(attempt: Attempt, x: Staged, space?: string): Promise<SignInAnswer> {
    const { clock, store } = this.#p;
    const keep = x.keep ?? (await this.#readFor(attempt, x));
    // From here on it is in the access that waits.
    await this.#p.bundles.change(attempt.rootId, untyped);
    attempt.root = store().tx((t) => {
      const root = this.still(t, attempt);
      if (x.from === undefined) this.#mustBeFree(t, root, x);
      const c = stateOf(root);
      this.guard(space ?? root.space, c.service);
      const shown = x.identity === null ? undefined : plain(x.identity.shown);
      changeRow(t, clock, root.id, {
        ...(space === undefined ? {} : { space }),
        ...(shown === undefined || c.named === true ? {} : { label: shown }),
        connection: {
          ...{ staged: { at: x.at }, reason: undefined, guide: undefined, setupStep: undefined },
          ...{ leadsTo: undefined, shown },
        },
      });
      keep?.(t);
      return rowOf(t, root.id);
    });
    return this.#attempts.stage(attempt, { ...x, keep });
  }
  /** Of a row beside the one that the proof was for: what this access may see is on its sheet as well. */
  async #readFor(attempt: Attempt, x: Passed): Promise<Passed['keep']> {
    const root = this.#p.store().readTx((r) => rowOf(r, attempt.rootId));
    const d = await descriptorOf(root);
    // Of one that is signed before anything is read, there is nothing to show yet.
    if (d === null || d.signIn === 'none') return undefined;
    return (await d.proof(root, draftOf(x.slot))).keep;
  }
  /** A new account is taken in only once. The same person is not a new one. */
  #mustBeFree(t: Tx, root: Account, { key }: Passed): void {
    if (key === null || root.identityKey === key) return;
    const holder = holderOf(t, key);
    if (holder !== null) throw new ConnectionError('already_connected', { accountId: holder.id });
  }

  /** Puts new access in force beside the old, and takes the old out (rule 49). Before the signature it waits. */
  async take(attempt: Attempt, x: Passed, space?: string): Promise<SignInAnswer> {
    if (await this.waits(attempt.rootId)) return this.stage(attempt, x, space);
    const back = await this.#p.bundles.add(attempt.rootId, x.slot, x.registration, {
      inForce: () => this.inForceNow(attempt.rootId),
      commit: (n) =>
        this.#p.store().tx((t) => {
          const root = this.still(t, attempt);
          this.#mustBeFree(t, root, x);
          // It is let in only while the guards let one in.
          if (stateOf(root).inForce === 0) this.guard(space ?? root.space, stateOf(root).service);
          return this.inForce(t, attempt, x, n, space);
        }),
    });
    FAULT: fault('in_force');
    return this.done(attempt, x, back ?? []);
  }
  inForceNow(rootId: string): number {
    return this.#p.store().readTx((r) => stateOf(rowOf(r, rootId)).inForce);
  }
  still(t: Tx, attempt: Attempt): Account {
    this.#attempts.mustBeNewest(attempt);
    if (!stillHolds(t, attempt.stamp))
      throw new XinuError('conflict', 'something has changed meanwhile, so nothing was stored');
    return rowOf(t, attempt.rootId);
  }

  async done(attempt: Attempt, x: Passed, back: readonly string[]): Promise<SignInAnswer> {
    const { rootId } = attempt;
    this.#attempts.finished(attempt);
    this.#access.forget(rootId);
    // The sign-in holds without this; a start takes out what is left here.
    await this.#p.bundles
      .only(rootId, () => {
        const now = this.#p.store().readTx((r) => findRow(r, rootId));
        return now === null ? null : { slot: stateOf(now).inForce, typed: true };
      })
      .catch((e: unknown) => this.#p.log().error('connections.old_slot', e, { account: rootId }));
    this.#health.catchUp(back);
    return { status: 'connected', proof: x.proof };
  }

  /** In the transaction that puts a slot in force. */
  inForce(t: Tx, attempt: Attempt, x: Passed, n: number, space?: string): string[] {
    const { clock } = this.#p;
    const root = rowOf(t, attempt.rootId);
    const c = stateOf(root);
    const now = clock.now();
    // Without a name nobody can tell whether it is the same person as before (rule 10).
    const unsure = c.inForce > 0 && (x.key === null || root.identityKey !== x.key);
    const shown = x.identity === null ? undefined : plain(x.identity.shown);
    const { lasts, open } = x;
    const entries = Object.fromEntries(
      Object.entries(x.slot.entries ?? {}).filter(([k]) => open.includes(k)),
    );
    const usedBy = (id: string): { use?: Use | undefined } => {
      const use = x.uses.get(id);
      return use === undefined ? {} : { use: use === 'read' ? undefined : use };
    };
    changeRow(t, clock, root.id, {
      ...{ ends: true, identityKey: x.key, ...(space === undefined ? {} : { space }) },
      ...(x.identity?.ownerId === undefined ? {} : { config: { ownerId: x.identity.ownerId } }),
      ...(unsure ? { binding: root.binding + 1 } : {}),
      ...(shown === undefined || c.named === true ? {} : { label: shown }),
      connection: {
        ...{ inForce: n, reason: undefined, slotsUnknown: undefined, guide: undefined, setupStep: undefined },
        staged: undefined,
        // Whoever ended what was left at the service ended this one with it, and signs in again now.
        ...(root.state === 'ok' ? {} : { left: undefined }),
        // What shares its program and came to nothing stays there from now on.
        ...(this.#attempts.sharing.isAwaited(attempt) ? { left: now } : {}),
        ...{
          lastCheck: now,
          deadlines: deadlinesOf(x.slot.tokens, lasts, x.at),
          ...(shown === undefined ? {} : { shown }),
        },
        ...(open.length === 0 ? {} : { entries }),
        ...usedBy(root.id),
      },
    });
    // What was approved and allowed stands under the parts, so each of them is somebody else's now, like the whole.
    for (const a of unsure ? family(t, root) : []) {
      if (a.id !== root.id) changeRow(t, clock, a.id, { binding: a.binding + 1 });
      this.#p.signals()?.bindingChanged(t, a.id);
      this.#p.grants()?.suspendAccount(t, a.id);
      const now = rowOf(t, a.id);
      descriptorNow(now)?.otherPerson?.(t, now);
    }
    for (const part of partRows(t, root.id)) {
      const said = x.allowed.get(part.id);
      const moved = space === undefined ? {} : { space };
      if (said === undefined) {
        if (space !== undefined) changeRow(t, clock, part.id, moved);
        continue;
      }
      const yes = said === 'yes';
      changeRow(t, clock, part.id, {
        ...{ ...moved, state: yes ? ('ok' as const) : ('needs_sign_in' as const), ends: true },
        connection: {
          ...{ inForce: yes ? n : stateOf(part).inForce, ...(yes ? usedBy(part.id) : {}) },
          reason: yes ? undefined : said === 'no' ? 'more_access_needed' : 'access_unknown',
        },
      });
    }
    x.keep?.(t);
    this.#p.audit()?.append(t, {
      kind: 'sign_in',
      body: { account: root.id, service: c.service, by: attempt.by.deviceId },
    });
    return this.#health.working(t, root.id);
  }
}
