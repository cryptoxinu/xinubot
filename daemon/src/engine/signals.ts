import type { CardRecord } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { type Tx, openOf } from '../store/index.ts';
import { goOn, takeUp } from './again.ts';
import type { Engine } from './engine.ts';
import { cancelledBy } from './fence.ts';
import { answerHold, openNext, raiseTapped, reworded } from './go-on.ts';
import { goesByItself } from './registry.ts';
import { actionsWhere, findRun, isPaused, readRun, runsWhere } from './rows.ts';
import { pushInput, storedInputs, writeInputs } from './run-states.ts';
import { type EngineSignals, type GivenBack, PROVIDER, type ReviewEnd, type TakenUp } from './types.ts';
import { sendNow } from './undo.ts';

/** What other lanes tell the engine. What must not be lost is a row; the call only wakes the engine to read it. */
export class Signals implements EngineSignals {
  readonly #e: Engine;

  constructor(e: Engine) {
    this.#e = e;
  }

  decided(actionId: string): void {
    this.#e.log.info('engine.decided', { action: actionId });
    this.#e.queue.pulse();
  }

  sendNow(t: Tx, actionId: string): void {
    sendNow(this.#e, t, actionId);
  }

  reviewEnded(t: Tx, end: ReviewEnd): void {
    const waiting = runsWhere(
      t,
      "state IN ('running', 'needs_owner') AND id IN (SELECT run_id FROM drafts WHERE id = ?)",
      [end.ref],
    );
    const byRef = runsWhere(t, "state = 'needs_owner' AND needs = 'draft_review' AND wait_ref = ?", [
      end.ref,
    ]);
    for (const run of new Map([...waiting, ...byRef].map((r) => [r.id, r])).values())
      pushInput(t, run, { kind: 'draft', ...end });
  }

  bindingChanged(t: Tx, account: string): void {
    for (const a of actionsWhere(t, "account = ? AND state IN ('proposed', 'approved')", [account]))
      this.#e.states.supersede(t, a.id, 'superseded');
  }

  accountPaused(t: Tx, account: string): void {
    for (const a of actionsWhere(t, "account = ? AND state = 'approved' AND undo_until IS NOT NULL", [
      account,
    ]))
      // One that a bot sends by itself is an ordinary draft again, and nobody has to say "Send now".
      if (!goesByItself(a)) this.#e.states.supersede(t, a.id, 'paused');
      else this.#e.states.hold(t, a.id);
  }

  replaced(t: Tx, actionId: string): void {
    this.#e.states.supersede(t, actionId, 'newer');
  }

  limitChanged(): void {
    this.#e.queue.pulse();
  }

  modelsBack(t: Tx): void {
    const sql = `UPDATE runs SET wait_until = ?1
      WHERE state = 'needs_owner' AND needs = 'limit' AND wait_ref = ?2 AND ifnull(wait_until, ?1 + 1) > ?1`;
    t.prepare(sql).run([this.#e.clock.now(), PROVIDER]);
    openOf(t).afterCommit.push(() => this.#e.queue.pulse());
  }

  handedBack(t: Tx, runId: string, back?: GivenBack): void {
    pushInput(t, findRun(t, runId), { kind: 'handed_back', ...(back === undefined ? {} : { back }) });
    openOf(t).afterCommit.push(() => this.#e.queue.pulse());
  }

  takenOver(t: Tx, runId: string): void {
    const inputs = storedInputs(t, runId);
    if (!inputs.some((i) => i.kind === 'handed_back')) return;
    writeInputs(
      t,
      runId,
      inputs.map((i) => (i.kind === 'handed_back' ? { ...i, past: true } : i)),
    );
  }

  nextLeg(t: Tx, runId: string): number {
    if (isPaused(t)) throw new XinuError('paused', 'Xinu Bot is paused');
    const run = readRun(t, runId);
    const goesOn = ['running', 'needs_owner'].includes(run.state) && cancelledBy(run) === null;
    if (!goesOn || run.leg === undefined) throw new XinuError('conflict', 'this run has no next leg');
    return openNext(this.#e, t, run);
  }

  answerHold(t: Tx, card: CardRecord, action: 'go_on' | 'stop_here', by: string): void {
    answerHold(this.#e, t, card, action, by);
  }

  raiseTapped(t: Tx, card: CardRecord): void {
    raiseTapped(t, card);
  }

  reworded(t: Tx, messageId: string): void {
    reworded(this.#e, t, messageId);
  }

  takeUp(t: Tx, runId: string): TakenUp {
    return takeUp(this.#e, t, runId);
  }

  goOn(t: Tx, runId: string): TakenUp {
    return goOn(this.#e, t, runId);
  }
}
