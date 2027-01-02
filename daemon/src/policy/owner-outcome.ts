import type { NoticeAction } from '@xinu/proto';
import { isPaused, readAction } from '../engine/rows.ts';
import { findSpec } from '../engine/registry.ts';
import { type ActionStates, comesLate } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { NoticeAct } from '../gateway/ports.ts';
import type { Logger } from '../log.ts';
import type { AuditSink, EngineControl } from '../ports.ts';
import { openOf } from '../store/index.ts';

const SAYS_NO: ReadonlySet<NoticeAction> = new Set(['not_there', 'not_done']);

/**
 * What the owner says on the card of a change of which nobody knows what became. "It is not there" is their word, and it
 * closes the action as not done. It needs no signature: nothing goes out by it, and one more of the same still has the
 * number of the first, so a late one is never doubled.
 */
export function ownerOutcome(o: {
  states: () => ActionStates;
  engine: () => Pick<EngineControl, 'lookAgain'>;
  audit: AuditSink;
  log: Logger;
}): NoticeAct {
  return (t, card, action, c) => {
    const of = t.prepare('SELECT action_id FROM cards WHERE id = ?').get([card.id])?.['action_id'];
    const a = typeof of === 'string' ? readAction(t, of) : null;
    if (a === null || !comesLate(findSpec(a.tool, a.operation), a))
      throw new XinuError('unsupported', 'this notice has no such button');
    if (action === 'look_again') {
      if (isPaused(t)) throw new XinuError('paused', 'Xinu Bot is paused, so nothing is looked up now');
      openOf(t).afterCommit.push(
        () =>
          void o
            .engine()
            .lookAgain(a.id)
            .catch((e: unknown) => o.log.error('engine.lookup', e, { action: a.id })),
      );
      return 'stays';
    }
    if (!SAYS_NO.has(action)) throw new XinuError('unsupported', 'this notice has no such button');
    // With this its card is settled too.
    o.states().resolve(t, a.id, 'failed', 'owner');
    o.audit.append(t, {
      kind: 'resolve',
      body: { actionId: a.id, runId: a.runId, outcome: 'failed', deviceId: c.deviceId },
    });
    return 'stays';
  };
}
