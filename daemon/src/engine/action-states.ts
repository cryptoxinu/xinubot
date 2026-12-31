import type { ActionState, JsonObject } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { undoSeconds } from '../policy/signed-items.ts';
import type { SqlValue, Tx } from '../store/index.ts';
import type { Engine } from './engine.ts';
import { failPart, fault } from './fault.ts';
import { tellFound, tellRun } from './found.ts';
import { dropUnknown, noteUnknown } from './health.ts';
import { byOwner, goesByItself, hooksOf, isOrdered, sentByEngine } from './registry.ts';
import { findRun, isBlanked, isPaused, readAction } from './rows.ts';
import { pushInput } from './run-states.ts';
import {
  type Action,
  type ActionStates,
  type Authority,
  EffectNotApplied,
  type Gen,
  type Receipt,
  openEnd,
} from './types.ts';

/** Superseded with one of these, the same content is asked for again, or the run is over: it has nothing to read. */
const UNTOLD = new Set(['stricter', 'duplicate_unresolved', 'run_ended']);

/** What the owner reads at an act for which their own message was the yes. The app links it to that message. */
const ORDERED = 'You ordered this';
const GONE_OUT: ReadonlySet<ActionState> = new Set(['dispatched', 'confirmed', 'unconfirmed']);

interface Change {
  reason?: string;
  gen?: Gen;
  set?: Readonly<Record<string, SqlValue>>;
  /** Between the new state and its event, as rule 10 orders the parts of a dispatch. */
  audit?: () => void;
}

/** Every transition is conditional on the state it starts from and carries its event and its hooks (rule 29). */
export class StoredActionStates implements ActionStates {
  readonly #e: Engine;
  /** The steps after which a hook has failed, and has not worked since. */
  readonly #failing = new Set<string>();

  constructor(e: Engine) {
    this.#e = e;
  }

  /** Told by `Effects.insert`, which has written the row as `proposed`. */
  proposed(t: Tx, a: Action): void {
    this.#announce(t, a, null);
  }

  approve(
    ...[t, id, by, gen, waits = false]: [t: Tx, id: string, by: Authority, gen: Gen, waits?: boolean]
  ): void {
    FAULT: fault('before_approve_commit');
    const a = readAction(t, id);
    const signed = byOwner({ authorisedBy: by });
    if (!signed && a.decision.answer !== 'allow')
      throw new XinuError('needs_approval', 'the policy did not allow this action');
    // Allowed for no run, a draft that has waited for its owner goes at once, and the engine sends it.
    const isFreed = !signed && gen === null && sentByEngine(a);
    if (isFreed && isPaused(t)) throw new XinuError('paused', 'Xinu Bot is paused');
    const approved = { ...a, authorisedBy: by };
    const undo =
      isFreed && !isOrdered(approved) ? { undo_until: a.createdAt } : this.#undoOf(t, approved, waits);
    this.#move(t, id, ['proposed'], 'approved', { gen, set: { authorised_by: by, ...undo } });
  }

  /** Even at zero the engine needs a due time for a signed or ordered send. A run can send at once without one. */
  #undoOf(t: Tx, a: Action, waits: boolean): { undo_until?: number } {
    const ms = undoSeconds(t) * 1000;
    const has = goesByItself(a) || (waits && ms > 0 && sentByEngine(a));
    return has && !isPaused(t) ? { undo_until: this.#e.clock.now() + ms } : {};
  }

  refuse(t: Tx, id: string, reason: string, gen: Gen): void {
    this.#move(t, id, ['proposed'], 'refused', { reason, gen });
  }

  expire(t: Tx, id: string, reason?: string): void {
    this.#move(t, id, ['proposed', 'approved'], 'expired', reason === undefined ? {} : { reason });
  }

  supersede(t: Tx, id: string, reason: string): void {
    this.#move(t, id, ['proposed', 'approved'], 'superseded', { reason });
  }

  dispatch(t: Tx, id: string, key: string, gen: NonNullable<Gen>): void {
    this.dispatchWith(t, id, key, gen, () => undefined);
  }

  /** `dispatch` with the audit row in its place. */
  dispatchWith(t: Tx, id: string, key: string, gen: NonNullable<Gen>, audit: () => void): void {
    this.#move(t, id, ['approved'], 'dispatched', { gen, set: { idempotency_key: key }, audit });
  }

  confirm(t: Tx, id: string, r: Receipt, gen: Gen): void {
    this.#move(t, id, ['dispatched'], 'confirmed', { gen, set: this.#receipt(t, id, r) });
  }

  unconfirm(t: Tx, id: string, reason: string, gen: Gen): void {
    this.#move(t, id, ['dispatched'], 'unconfirmed', { reason, gen });
    const a = readAction(t, id);
    if ((this.#e.paused || isPaused(t)) && !isBlanked(a)) noteUnknown(t, a, 'outcome_unchecked');
  }

  fail(t: Tx, id: string, reason: string, gen: Gen): void {
    this.#move(t, id, ['dispatched'], 'failed', { reason, gen });
  }

  /** `ref`: what a look has found out beside that it was done. */
  resolve(t: Tx, id: string, to: 'confirmed' | 'failed', by: 'lookup' | 'owner', ref: JsonObject = {}): void {
    const seen: Receipt = { level: 'read_back', ref: { ...ref, by }, at: this.#e.clock.now() };
    const set = to === 'confirmed' ? this.#receipt(t, id, seen) : {};
    this.#move(t, id, ['unconfirmed'], to, { reason: by, set });
  }

  /** It stays confirmed. Whoever has heard that nobody knows it yet hears this too, once nothing of it is awaited any more. */
  correct(t: Tx, id: string, r: Receipt): void {
    if (openEnd(readAction(t, id).receipt) !== 'awaited')
      throw new XinuError('conflict', 'nothing more of this action is awaited');
    this.#move(t, id, ['confirmed'], 'confirmed', { set: this.#receipt(t, id, r) });
    this.#e.effects.noteReceipt(t, id);
    const a = readAction(t, id);
    if (openEnd(a.receipt) === null) tellRun(t, a, findRun(t, a.runId));
  }

  /** The signed target cannot change, so the ids that the service gave labels made for this action stand beside it, once. */
  keepLabelIds(t: Tx, id: string, ids: readonly (string | null)[]): void {
    const { changes } = t
      .prepare(
        `UPDATE actions SET facts = json_set(facts, '$.gmailLabelIds', json(?))
         WHERE id = ? AND state = 'dispatched' AND tool = 'mail' AND operation = 'label'
           AND facts -> '$.gmailLabelIds' IS NULL`,
      )
      .run([JSON.stringify(ids), id]);
    if (changes !== 1) throw new EffectNotApplied('the new label ids could not be recorded');
  }

  /**
   * Takes the undo time away, so that nothing sends it by itself; the card then offers "Send now" (rule 32). What the owner
   * has neither approved nor ordered has no such card: it is over, and its draft waits as before.
   */
  hold(t: Tx, id: string): void {
    if (goesByItself(readAction(t, id))) this.#setUndo(t, id, null);
    else this.supersede(t, id, 'run_ended');
  }

  /** "Send now": the undo time ends at once. */
  release(t: Tx, id: string): void {
    this.#setUndo(t, id, this.#e.clock.now());
  }

  #setUndo(t: Tx, id: string, at: number | null): void {
    const { changes } = t
      .prepare("UPDATE actions SET undo_until = ? WHERE id = ? AND state = 'approved'")
      .run([at, id]);
    if (changes !== 1) throw new XinuError('conflict', 'the action does not wait to be sent');
    this.#announce(t, readAction(t, id), 'approved');
  }

  /** The receipt of an action whose content a purge took keeps its level alone. */
  #receipt(t: Tx, id: string, r: Receipt): Record<string, SqlValue> {
    const a = readAction(t, id);
    return {
      ...(isBlanked(a) ? {} : { receipt: JSON.stringify(r) }),
      receipt_level: r.level,
    };
  }

  #move(t: Tx, id: string, from: readonly ActionState[], to: ActionState, c: Change): void {
    const before = readAction(t, id);
    if (!from.includes(before.state))
      throw new XinuError('conflict', `an action that is ${before.state} does not become ${to}`, {
        state: before.state,
      });
    if (c.gen !== undefined && c.gen !== null) this.#e.fence.check(t, before, c.gen);
    if (to === 'dispatched') FAULT: failPart('state');
    const set = { ...c.set, state: to, state_reason: c.reason ?? null };
    const columns = Object.keys(set);
    const { changes } = t
      .prepare(`UPDATE actions SET ${columns.map((k) => `${k} = ?`).join(', ')} WHERE id = ? AND state = ?`)
      .run([...Object.values(set), id, before.state]);
    if (changes !== 1) throw new XinuError('conflict', 'the action has moved on');
    c.audit?.();
    this.#announce(t, readAction(t, id), before.state);
  }

  /** The event, what the run has to read, and the hooks. */
  #announce(t: Tx, a: Action, from: ActionState | null): void {
    if (a.state === 'dispatched') FAULT: failPart('event');
    const run = findRun(t, a.runId);
    t.append({
      type: 'action.state',
      ...(run === null ? {} : { threadId: run.threadId }),
      payload: {
        ...{ actionId: a.id, state: a.state },
        ...(a.receipt === undefined || isBlanked(a) ? {} : { receipt: a.receipt }),
        ...(a.receiptLevel === undefined ? {} : { receiptLevel: a.receiptLevel }),
        ...orderedBy(a),
      },
    });
    if (from === 'unconfirmed') {
      dropUnknown(t, a.id);
      tellFound(t, a, run);
    }
    const engines = sentByEngine(a);
    if (from === 'proposed' && !engines && this.#isAnswer(a))
      pushInput(t, run, { kind: 'decision', actionId: a.id, result: a.state });
    if (engines && ['confirmed', 'failed', 'unconfirmed'].includes(a.state))
      pushInput(t, run, { kind: 'action_result', actionId: a.id, state: a.state });

    const step = `${a.tool}.${a.operation} ${a.state}`;
    let failed = false;
    for (const hook of hooksOf(a.tool, a.operation)) {
      // A send never goes out while its draft can still be edited, so here a hook that throws stops everything.
      if (a.state === 'dispatched') hook.fn(t, a, from);
      else {
        try {
          t.savepoint(() => hook.fn(t, a, from));
        } catch (e) {
          this.#e.log.error('engine.hook', e, { hook: hook.name, action: a.id, state: a.state });
          failed = true;
          const words = `What comes after ${a.tool}.${a.operation} did not work. The action itself is not concerned.`;
          this.#e.health.report(t, 'engine.hook', 'degraded', words);
        }
      }
    }
    // It works again once every step that failed has gone through.
    if (failed) this.#failing.add(step);
    else if (this.#failing.delete(step) && this.#failing.size === 0)
      this.#e.health.report(t, 'engine.hook', 'ok');
    if (a.state === 'dispatched') FAULT: failPart('hook');
  }

  #isAnswer(a: Action): boolean {
    if (a.state === 'approved') return byOwner(a) || goesByItself(a);
    return a.state !== 'superseded' || !UNTOLD.has(a.stateReason ?? '');
  }
}

/** Not where they signed a card after all: then that was their yes. */
function orderedBy(a: Action): { ordered?: { messageId: string; text: string } } {
  const order = a.facts.order ?? a.facts.own;
  const isTheirs = GONE_OUT.has(a.state) && !isBlanked(a) && !byOwner(a);
  // A routine whose sheet they signed has no message that ordered it.
  if (order === undefined || order.message === '' || !isTheirs) return {};
  return { ordered: { messageId: order.message, text: ORDERED } };
}
