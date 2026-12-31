import { randomUUID } from 'node:crypto';
import type { CardRecord, Json } from '@xinu/proto';
import { type Reader, epochOf, readAction } from '../engine/rows.ts';
import { sentByEngine, findSpec } from '../engine/registry.ts';
import type { Action, ActionStates, Effects } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Approvals } from './approvals.ts';
import { judge } from './judge.ts';
import { readPayload } from './payload.ts';
import { onSheet } from './steps.ts';
import { traceOf } from './trace.ts';
import type { Decision, Trace } from './types.ts';
import { type VerifyParts, judgedAgain } from './verify.ts';

/** How long an expired card offers "Ask again" (07, section 11). */
const AGAIN_MS = 24 * 60 * 60_000;

export interface CardAnswerParts extends VerifyParts {
  store: () => Store;
  clock: Clock;
  log: Logger;
  approvals: Approvals;
  effects: () => Effects;
  states: () => ActionStates;
}

const actionOf = (v: Json): unknown =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length === 1
    ? v['action']
    : null;
const wrongForm = (): never => {
  throw new XinuError('invalid_argument', 'the answer does not fit the card');
};

/** The two answers of an `approval` card that need no signature, since neither allows anything (rule 32). */
export class CardAnswers {
  readonly #o: CardAnswerParts;

  constructor(o: CardAnswerParts) {
    this.#o = o;
  }

  approval(t: Tx, card: CardRecord, answer: Json): 'final' | 'stays' {
    const action = actionOf(answer);
    const a = readAction(t, actionIdOf(t, card));
    if (action === 'check_again' && card.state === 'open') {
      // The look-up waits for the outside, so it begins after the commit, which the mark shows.
      const mark = randomUUID();
      t.prepare("UPDATE actions SET offer = json_set(offer, '$.checking', ?) WHERE id = ?").run([mark, a.id]);
      void Promise.resolve().then(() => this.#checkAgain(a.id, card.id, mark));
      return 'stays';
    }
    if (action === 'ask_again' && card.state === 'expired') {
      this.#askAgain(t, a);
      return 'final';
    }
    return wrongForm();
  }

  /** "Not now" on a sheet, or on an older card that renewed grants. A sheet is signed on a route of its own. */
  dismissed(answer: Json): 'final' {
    return actionOf(answer) === 'dismiss' ? 'final' : wrongForm();
  }

  async #checkAgain(actionId: string, cardId: string, mark: string): Promise<void> {
    const { store, log, effects } = this.#o;
    try {
      const earlier = store().readTx((r) => earlierOf(r, actionId, mark));
      if (earlier === null) return;
      for (const id of earlier) {
        try {
          await effects().reconcile(id);
        } catch (e) {
          log.error('policy.check_again', e, { action: id });
        }
      }
      store().tx((t) => {
        t.prepare("UPDATE actions SET offer = json_remove(offer, '$.checking') WHERE id = ?").run([actionId]);
        const a = readAction(t, actionId);
        const open = t.prepare('SELECT state FROM cards WHERE id = ?').get([cardId])?.['state'] === 'open';
        if (a.state !== 'proposed' || !open) return;
        const { decision, trace } = this.#now(t, a);
        trace.note(t, a.id);
        if (decision.answer === 'block') return this.#o.states().supersede(t, a.id, 'stale_policy');
        t.prepare('UPDATE actions SET decision = ?, labels = ? WHERE id = ?').run([
          ...[JSON.stringify(asked(decision)), JSON.stringify(trace.labels), a.id],
        ]);
        this.#o.approvals.redraw(t, a.id, cardId);
      });
    } catch (e) {
      log.error('policy.check_again', e, { action: actionId });
    }
  }

  /** The same content with the same intent, judged by the rules of now, as a new action with a card of its own. */
  #askAgain(t: Tx, a: Action): void {
    const { clock, effects, approvals } = this.#o;
    const now = clock.now();
    if (a.state !== 'expired')
      throw new XinuError('conflict', 'the action did not expire', { state: a.state });
    if (now > a.expiresAt + AGAIN_MS) throw new XinuError('approval_expired', 'it is too late to ask again');
    if (sentByEngine(a) || findSpec(a.tool, a.operation)?.run === undefined)
      throw new XinuError('unsupported', 'this cannot be done without the run that asked for it');
    const { decision, trace } = this.#now(t, a);
    if (decision.answer === 'block')
      throw new XinuError('policy_blocked', 'the policy now refuses this', {
        rule: decision.rules[0]?.ruleId ?? '',
      });
    const { runId, stepId, tool, operation, machine, target, facts, binding } = a;
    const { labels } = trace;
    const next = effects().insert(t, {
      action: {
        ...{ runId, stepId, tool, operation, machine, target, facts, labels, binding },
        ...{ payload: readPayload(this.#o.blobs, a.payloadBlob), decision: asked(decision) },
        ...{ epoch: epochOf(t), expiresAt: now + (a.expiresAt - a.createdAt) },
        ...(a.intentId === undefined ? {} : { intentId: a.intentId }),
      },
      digest: a.digest,
      ...(a.targetKey === undefined ? {} : { targetKey: a.targetKey }),
      ...(a.textDigest === undefined ? {} : { textDigest: a.textDigest }),
    });
    trace.note(t, next.id);
    approvals.requestIn(t, next.id);
  }

  #now(t: Tx, a: Action): { decision: Decision; trace: Trace } {
    const { blobs, dataRoot, clock } = this.#o;
    // Who wrote in the thread cannot be asked for here, so what the first judgement found of it stands. That one
    // believed the tool only where no receiver was a stranger.
    const believed = !a.decision.rules.some((r) => r.ruleId === 'floor.first_contact');
    const known: Action = {
      ...a,
      facts: { ...a.facts, repliedTo: believed ? (a.facts.repliedTo ?? []) : [] },
    };
    const c = judgedAgain(t, known, readPayload(blobs, a.payloadBlob), this.#o, clock.now());
    const judged = judge(c, { dataRoot, grant: undefined, sheet: onSheet(a.decision) });
    return { decision: judged.decision, trace: traceOf(this.#o, c, judged) };
  }
}

/** It is on a card, so it waits for the owner also when the rules of now would let it go. */
const asked = (d: Decision): Decision =>
  d.answer === 'ask' ? d : { ...d, answer: 'ask', covers: [], choices: ['once', 'deny'] };

function actionIdOf(r: Reader, card: CardRecord): string {
  const id = r.prepare('SELECT action_id FROM cards WHERE id = ?').get([card.id])?.['action_id'];
  if (typeof id !== 'string') throw new XinuError('not_found', 'the card belongs to no action');
  return id;
}

/**
 * The copies on the card that are actions, or null when the tap that asked for it was taken back. What became of a
 * hand-off is found by the lane that made it.
 */
function earlierOf(r: Reader, actionId: string, mark: string): string[] | null {
  const offer = r.prepare('SELECT offer FROM actions WHERE id = ?').get([actionId])?.['offer'];
  if (typeof offer !== 'string') return null;
  const { earlier, checking } = JSON.parse(offer) as { earlier: string[]; checking?: string };
  if (checking !== mark) return null;
  return earlier.filter((id) => r.prepare('SELECT 1 AS n FROM actions WHERE id = ?').get([id]) !== undefined);
}
