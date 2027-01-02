import type { Json, SendTarget } from '@xinu/proto';
import { byOwner } from '../engine/registry.ts';
import { type Reader, readAction } from '../engine/rows.ts';
import type { Action, ActionStates, EngineSignals, ReviewEnd } from '../engine/types.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import { recipientsOf } from '../policy/case.ts';
import { seriesOf } from '../policy/series.ts';
import type { ContactsSent } from '../policy/types.ts';
import type { Tx } from '../store/index.ts';
import { type Change, type Drafts, flagged, isHeld, isReviewWarning } from '../voices/drafts.ts';
import { settleNameless } from '../voices/nameless.ts';
import { lastEvent } from '../voices/owner-acts.ts';
import type { StyleEvents } from '../voices/style-events.ts';
import { momentIn } from '../voices/thread-flags.ts';
import type { Draft, DraftState } from '../voices/types.ts';
import { without } from '../voices/without.ts';
import { accountRow, mustBeAsShown } from './effect.ts';
import { tellNotAfterAll, tellNotSent, tellSignedNotSent } from './send-if-allowed.ts';
import { type How, sentHooks, waysOf } from './senders.ts';
import { endFollowers, hasBegun, restOnNewCard } from './series.ts';
import { isLateForMac, whyNot } from './words.ts';

export interface StateParts {
  clock: Clock;
  log: Logger;
  drafts: () => Drafts;
  styles: () => StyleEvents;
  contacts: () => ContactsSent;
  states: () => ActionStates;
  signals: () => EngineSignals;
}

interface Went {
  by: 'owner' | 'bot';
  how: How;
  on: string | null;
  at: number;
  actionId?: string;
}
const REASONS = { edit: 'edited', discard: 'discarded', expire: 'expired' } as const;

/** Keeps each draft in step with the action behind it, in the transaction of every move (rule 29). */
export class DraftStates {
  readonly #o: StateParts;
  constructor(o: StateParts) {
    this.#o = o;
  }

  /** After a move of the action, and at a start for a draft that missed one. */
  follow(t: Tx, a: Action): void {
    const row = t.prepare('SELECT id, text_blob FROM drafts WHERE action_id = ?').get([a.id]);
    if (row === undefined) {
      // One that no card shows is nobody's word any more.
      if (a.state === 'dispatched') throw new XinuError('conflict', 'no draft stands behind this send');
      return;
    }
    const id = String(row['id']);
    if (String(row['text_blob']).startsWith('purged:')) return this.#blanked(t, id, a);
    const d = this.#o.drafts().read(t, id);
    switch (a.state) {
      case 'proposed':
        return;
      case 'approved':
        return void this.#o
          .drafts()
          .save(t, { ...atSignature(t, this.#keptBack(t, d, a), a), state: 'prepared' });
      case 'dispatched':
        mustBeAsShown(t, this.#o.drafts(), d, a);
        // It waits for nothing any more. Keep the sequence of the owner's signature.
        return void this.#o.drafts().save(t, {
          ...atSignature(t, { ...d, context: without(d.context, 'canSend') }, a),
          state: 'sending',
        });
      case 'unconfirmed':
        // At the first doubt nothing after it goes by itself. What is left has its card once the owner has settled this one.
        endFollowers(t, this.#o, seriesOf(t, a.id), nOf(t, a) + 1);
        return void this.#o.drafts().save(t, { ...d, state: 'sending' });
      case 'confirmed':
        return this.#stands(t, d, a);
      case 'refused':
      case 'failed':
      case 'expired':
      case 'superseded':
        return this.#over(t, d, a);
    }
  }

  /** A start or a pause has taken the time to undo from an answer of the owner. They think that it has gone, and hear of it now. */
  #keptBack(t: Tx, d: Draft, a: Action): Draft {
    const { ownAnswer } = d.context;
    const isKept = a.undoUntil === undefined;
    if (ownAnswer === undefined || (ownAnswer.told === true) === isKept) return d;
    // They have tapped "Send now", so whatever stops it from here on is news again.
    if (!isKept) return { ...d, context: { ...d.context, ownAnswer: without(ownAnswer, 'told') } };
    tellNotSent(t, d, whyNot({ state: 'superseded', stateReason: 'run_ended' }) ?? '');
    return { ...d, context: { ...d.context, ownAnswer: { ...ownAnswer, told: true } } };
  }
  /** One message has gone. Of a series the next one follows, and what cannot follow has a card of its own. */
  #stands(t: Tx, d: Draft, a: Action): void {
    const members = seriesOf(t, a.id);
    const next = members[nOf(t, a) + 1];
    if (next === undefined) return this.sent(t, d, a);
    // Only the review of the whole draft covers the rest. Resolving this action alone still splits the card.
    if (a.stateReason === 'owner' && a.receipt?.ref['reportedSeries'] === next.seriesId) {
      endFollowers(t, this.#o, members, next.n);
      return this.sent(t, d, a);
    }
    const approval = next.approvalId;
    if (approval !== null && readAction(t, next.actionId).state === 'proposed') {
      try {
        t.savepoint(() => {
          this.#o.drafts().save(t, { ...d, actionId: next.actionId });
          this.#o.states().approve(t, next.actionId, `approval:${approval}`, null);
          // The time to take it back was over with the first. While everything is paused it waits for "Send now".
          if (readAction(t, next.actionId).undoUntil !== undefined)
            this.#o.states().release(t, next.actionId);
        });
        return;
      } catch (e) {
        this.#o.log.error('outbound.series', e, { draft: d.id, action: next.actionId });
      }
    }
    this.#endedAt(t, d, a, next.n, 'The series stopped here. What is above it stands on X.');
  }
  /** What is on the card up to `from` has gone, and what is left is on another one. */
  #endedAt(t: Tx, d: Draft, a: Action, from: number, why: string): void {
    const members = seriesOf(t, a.id);
    const last = members[from - 1];
    if (last === undefined) throw new XinuError('conflict', 'nothing of this series stands');
    endFollowers(t, this.#o, members, from);
    const { kind } = accountRow(t, d.accountId);
    const left = restOnNewCard(t, this.#o, { d, kind, members, from, stands: from, why });
    this.sent(t, { ...left, actionId: last.actionId }, readAction(t, last.actionId));
  }

  /** The draft is the owner's again. When they had said yes to it, its card says why it did not go. */
  #over(t: Tx, d: Draft, a: Action): void {
    const n = nOf(t, a);
    endFollowers(t, this.#o, seriesOf(t, a.id), n + 1);
    const said = waysOf(accountRow(t, d.accountId).kind)?.whyNot?.(t, a) ?? null;
    const why = said?.words ?? (a.authorisedBy === undefined ? null : whyNot(a, d.context));
    if (n > 0) return this.#endedAt(t, d, a, n, why ?? 'The posts before this one stand.');
    // Whoever was to send it has refused it. One that has waited for the owner's word is not tried a second time.
    const isLast = a.state === 'failed' && d.context.toGo?.held === true;
    const reopenedContext = {
      ...without(d.context, ...(isLast || d.context.toGo?.toSign !== undefined ? (['toGo'] as const) : [])),
      ...(why === null ? {} : { notSent: why }),
      ...(said?.canSend === undefined ? {} : { canSend: said.canSend }),
    };
    // A send that the owner refused, took back or let lie is a no to it, and what they said before that asks for nothing.
    const isBots = a.authorisedBy !== undefined && !byOwner(a);
    const context = isBots ? reopenedContext : { ...reopenedContext, acted: lastEvent(t) };
    const changed = said?.changed;
    const reopened = { ...d, context, state: 'open' as const, actionId: null };
    this.#o.drafts().save(
      t,
      changed === undefined
        ? reopened
        : {
            ...reopened,
            target: changed.target as unknown as Json,
            context: { ...context, shown: changed.shown },
            rev: d.rev + 1,
          },
    );
    if (why === null) return;
    const { ownAnswer } = d.context;
    if (a.facts.own?.signedText === true)
      tellSignedNotSent(t, d, why + ' Check the draft and send it yourself, or review Text orders.');
    else if (ownAnswer !== undefined && ownAnswer.told !== true) tellNotSent(t, d, why);
    else if (isLast) tellNotAfterAll(t, d, why);
    // They signed it a while ago and count on it.
    else if (a.stateReason === 'lookup' || isLateForMac(a, d.context)) tellSignedNotSent(t, d, why);
  }

  sent(t: Tx, d: Draft, a: Action): void {
    this.went(t, d, {
      ...{ by: byOwner(a) ? 'owner' : 'bot', on: approvedOn(t, a), at: this.#o.clock.now(), actionId: a.id },
      how: a.stateReason === 'owner' ? 'owner_resolved' : 'confirmed',
    });
  }

  /** Everything that follows once a message is out, whoever sent it. `on`: the device on which the owner did. */
  went(t: Tx, d: Draft, w: Went): void {
    const { by, at, actionId } = w;
    for (const { account, handle } of recipientsOf(d.target as unknown as SendTarget, []))
      this.#o.contacts().record(t, account, handle, at, by);
    const drafts = this.#o.drafts();
    // One that the owner did not see says nothing of how they write.
    if (by === 'owner' && d.context.untouched) this.#o.styles().record(t, d, 'accepted');
    else if (by === 'owner')
      this.#o.styles().record(t, d, 'edited', { text: drafts.textOf(t, d), blob: d.textBlob });
    const context = without(d.context, 'notSent', 'canSend', 'copies', 'mayHaveGone');
    const { d: gone, body } = drafts.save(t, { ...d, context, state: 'sent' }, { card: 'later' });
    const card = t.prepare('SELECT state FROM cards WHERE id = ?').get([d.cardId]);
    if (card?.['state'] === 'open' || card?.['state'] === 'expired')
      t.updateCard(d.cardId, { body, state: 'resolved', resolvedBy: w.on });
    const when = momentIn(at, ownerZone(t));
    for (const other of drafts.others(t, gone)) {
      // It was to go as well, and has waited for nothing but this answer.
      if (isHeld(other) && other.context.takenOver !== true) continue;
      const warned = flagged(other.context, 'you_replied', true, `You answered this, ${when}.`);
      drafts.save(t, { ...other, context: { ...warned, replySource: `draft:${gone.id}` } });
    }
    this.#ended(t, { ref: d.id, state: 'sent', ...(actionId === undefined ? {} : { actionId }) });
    for (const fn of sentHooks()) {
      try {
        t.savepoint(() => fn(t, gone, w.how));
      } catch (e) {
        this.#o.log.error('outbound.sent', e, { draft: d.id });
      }
    }
  }

  /** Its words are deleted: it can end, and never opens again. Nothing is learned from it (rule 21). */
  #blanked(t: Tx, id: string, a: Action): void {
    const next: DraftState =
      a.state === 'confirmed'
        ? 'sent'
        : ['dispatched', 'unconfirmed'].includes(a.state)
          ? 'sending'
          : 'discarded';
    t.prepare('UPDATE drafts SET state = ? WHERE id = ?').run([next, id]);
    endFollowers(t, this.#o, seriesOf(t, a.id), nOf(t, a) + 1);
    if (next === 'sending') return;
    settleNameless(t, id, next, approvedOn(t, a));
    this.#ended(t, { ref: id, state: next, actionId: a.id });
  }
  #ended(t: Tx, end: ReviewEnd): void {
    this.#o.signals().reviewEnded(t, end);
  }

  /** A new warning invalidates only an outstanding question. An owner's edit also takes back an approved send. */
  changing(t: Tx, d: Draft, change: Change): void {
    if (isReviewWarning(change)) {
      if (d.actionId !== null && readAction(t, d.actionId).state === 'proposed')
        this.#o.states().supersede(t, d.actionId, change);
      return;
    }
    if (d.actionId !== null) {
      const { state } = readAction(t, d.actionId);
      if (hasBegun(t, d.actionId))
        throw new XinuError('conflict', 'a part of this stands already', { state: 'sending' });
      if (state === 'proposed' || state === 'approved')
        this.#o.states().supersede(t, d.actionId, REASONS[change]);
      else if (['dispatched', 'unconfirmed', 'confirmed'].includes(state))
        throw new XinuError('conflict', 'this message is on its way', { state });
    }
    if (change !== 'edit')
      this.#ended(t, { ref: d.id, state: change === 'discard' ? 'discarded' : 'expired' });
  }
}

/** One signature, even when pausing and releasing Undo announce the approved state again. */
function approvalOf(r: Reader, a: Action) {
  if (a.authorisedBy?.startsWith('approval:') !== true) return undefined;
  return r
    .prepare(
      `SELECT device_id, seq FROM approvals WHERE id = ? AND action_id = ?
       AND decision IN ('once', 'task', 'always')`,
    )
    .get([a.authorisedBy.slice('approval:'.length), a.id]);
}

/** Dispatch also covers a draft signed before the upgrade or one whose approval hook failed. */
function atSignature(r: Reader, d: Draft, a: Action): Draft {
  const row = approvalOf(r, a);
  if (row === undefined) return d;
  return { ...d, context: { ...d.context, acted: Number(row['seq']) } };
}

/** Which one of its series it is; 0 for a send of its own. */
const nOf = (r: Reader, a: Action): number => seriesOf(r, a.id).find((m) => m.actionId === a.id)?.n ?? 0;

/** The device on which the owner said yes to it. */
function approvedOn(r: Reader, a: Action): string | null {
  const [by, card = ''] = (a.authorisedBy ?? '').split(':', 2);
  const row =
    by === 'answer'
      ? r.prepare('SELECT resolved_by AS device_id FROM cards WHERE id = ?').get([card])
      : approvalOf(r, a);
  return typeof row?.['device_id'] === 'string' ? row['device_id'] : null;
}
