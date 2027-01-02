import type { JsonObject } from '@xinu/proto';
import { byOwner, goesByItself } from '../engine/registry.ts';
import { type Reader, readAction } from '../engine/rows.ts';
import type { Action, ActionStates, Effects, EngineSignals } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import { offerOf } from '../policy/approvals.ts';
import type { Policy } from '../policy/types.ts';
import { type Store, type Tx, openOf } from '../store/index.ts';
import type { Drafts } from '../voices/drafts.ts';
import type { DraftAnswer } from '../voices/ports.ts';
import type { Draft } from '../voices/types.ts';

export interface TapParts {
  store: () => Store;
  log: Logger;
  drafts: () => Drafts;
  states: () => ActionStates;
  signals: () => EngineSignals;
  effects: () => Pick<Effects, 'reconcile'>;
  policy: () => Pick<Policy, 'offer'>;
  isStopping: () => boolean;
}

/** What the owner taps on a draft after "Send". None of it allows anything that was not signed (rule 47). */
export function sendTaps(o: TapParts): Record<'undo' | 'send_now' | 'check_again', DraftAnswer> {
  /** The one that the card named, when it is still the one behind the draft. */
  function linked(t: Tx, d: Draft, answer: JsonObject): Action {
    if (typeof answer['actionId'] !== 'string' || answer['actionId'] !== d.actionId)
      throw new XinuError('conflict', 'that is not the send of this draft any more', o.drafts().stored(t, d));
    return readAction(t, d.actionId);
  }

  /** What a bot was to send, and the owner took back, goes by nobody's hand but theirs from here on. */
  function seenFirst(t: Tx, draftId: string): void {
    const d = o.drafts().read(t, draftId);
    o.drafts().save(t, { ...d, context: { ...d.context, seeFirst: true } });
  }

  async function lookAgain(draftId: string): Promise<void> {
    const ids = o.store().readTx((r) => unknownOf(r, o.drafts().read(r, draftId)));
    for (const id of ids) {
      try {
        await o.effects().reconcile(id);
      } catch (e) {
        o.log.error('outbound.check_again', e, { action: id });
      }
    }
    if (o.isStopping()) return;
    o.store().tx((t) => {
      const d = o.drafts().read(t, draftId);
      if (d.actionId === null || readAction(t, d.actionId).state !== 'proposed') return;
      o.policy().offer(t, d.actionId);
      o.drafts().save(t, d);
    });
  }

  return {
    undo(t, d, answer) {
      const a = linked(t, d, answer);
      if (a.state !== 'approved' || !(goesByItself(a) || a.undoUntil !== undefined))
        throw new XinuError('conflict', 'this cannot be taken back any more', { state: a.state });
      o.states().supersede(t, a.id, 'undone');
      if (!byOwner(a)) seenFirst(t, d.id);
      return 'stays';
    },
    send_now(t, d, answer) {
      o.signals().sendNow(t, linked(t, d, answer).id);
      return 'stays';
    },
    check_again(t, d, answer) {
      if (answer['actionId'] !== undefined) linked(t, d, answer);
      openOf(t).afterCommit.push(() => {
        lookAgain(d.id).catch((e: unknown) => o.log.error('outbound.check_again', e, { draft: d.id }));
      });
      return 'stays';
    },
  };
}

/** Its own send, and the earlier copies that its card names. What became of one sent by hand only the owner can say. */
function unknownOf(r: Reader, d: Draft): string[] {
  if (d.actionId === null) return [];
  const a = readAction(r, d.actionId);
  const earlier = a.state === 'proposed' ? (offerOf(r, a)?.earlier ?? []) : [];
  return [a.id, ...earlier.map((e) => e.id)].filter(
    (id) =>
      r.prepare("SELECT 1 AS n FROM actions WHERE id = ? AND state = 'unconfirmed'").get([id]) !== undefined,
  );
}
