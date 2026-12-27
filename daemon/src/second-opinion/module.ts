import type { Json, Operation, SecondOpinionAsked } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { onQuestion } from '../gateway/asked.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import { ownerActed } from '../gateway/owner-act.ts';
import { Visibility, hidden } from '../gateway/private.ts';
import type { DaemonModule, Host } from '../host.ts';
import { HIDDEN } from '../memory/tombstones.ts';
import { type RouteInput, mount } from '../routes.ts';
import { registerBeside } from '../runtime/beside.ts';
import { registerTurnHandler } from '../runtime/turn-handlers.ts';
import { ASKING, OFFER, SecondOpinions, headOf } from './opinions.ts';
import { toldBeside } from './told.ts';

/** The same question to a model of another company, when the owner asks for it (L96, R-591). It does nothing else. */
export function secondOpinionModule(): DaemonModule {
  let opinions: SecondOpinions | null = null;
  let unhook: (() => void) | null = null;
  let since = 0;
  return {
    name: 'second-opinion',
    core: false,
    requires: ['budget', 'linkedRuns', 'redactor'],
    wants: ['modelChoice', 'modelClient', 'allowedChain', 'viewCards'],
    wire(h: Host) {
      const all = new SecondOpinions({
        ...{ clock: h.clock, store: () => h.store, log: () => h.log },
        choice: () => h.port('modelChoice'),
        client: () => h.port('modelClient'),
        allowed: () => h.port('allowedChain'),
        budget: () => h.port('budget'),
        linked: () => h.port('linkedRuns'),
        redactor: () => h.port('redactor'),
        cards: () => h.port('viewCards'),
        begun: () => h.need('second-opinion'),
      });
      since = h.clock.now();
      opinions = all;
      registerTurnHandler('second-opinion', 15, all.answer);
      registerBeside('second-opinion', toldBeside);
      onNoticeAction(ASKING, (t, card, _action, c) => {
        all.takeBack(t, card.id, c.deviceId);
        return 'stays';
      });
      onQuestion(OFFER, (t, card, w, c) => all.offered(t, card.id, w, c.deviceId));
      mount<RouteInput<Operation>, SecondOpinionAsked>('POST /messages/{id}/second-opinion', {
        handle(t, { params }, c) {
          const row = t
            .prepare(`SELECT thread_id, role, run_id FROM messages WHERE id = ? AND id NOT IN (${HIDDEN})`)
            .get([params['id'] ?? '']);
          if (row === undefined || !new Visibility(t, c.deviceId).thread(String(row['thread_id'])))
            return hidden('message');
          if (row['role'] !== 'bot' || typeof row['run_id'] !== 'string')
            throw new XinuError('invalid_argument', 'a second opinion is about an answer of a bot');
          ownerActed(t, c.deviceId, h.clock.now());
          const [threadId, runId] = [String(row['thread_id']), row['run_id']];
          const cardId = all.ask(t, {
            threadId,
            runId,
            about: runId,
            deviceId: c.deviceId,
            since: headOf(t),
          });
          return { status: 202, response: { cardId } };
        },
        present: (_, r) => r as unknown as Json,
      });
    },
    work(h) {
      unhook ??= h.store.onCommit((events) => opinions?.saw(events));
      opinions?.start(since);
      return Promise.resolve();
    },
    async stop() {
      unhook?.();
      unhook = null;
      await opinions?.stop();
    },
  };
}
