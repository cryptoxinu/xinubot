import type { CardRecord, SecretOnceAnswer, SecretOnceRequest } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { ownerActed } from '../gateway/owner-act.ts';
import { visibleCard } from '../gateway/routes/cards.ts';
import type { Clock } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Store } from '../store/index.ts';
import type { WorkAgent } from './work-agent.ts';

export interface OnceParts {
  store: () => Store;
  clock: Clock;
  agent: () => Pick<WorkAgent, 'page' | 'code'>;
  notify: (threadId: string) => void;
}
type Form = Extract<CardRecord, { kind: 'secret_form' }>;

/** The form of a program that waits for the owner, while it is open. */
function formOf(r: Reader, id: string, deviceId: string): Form {
  const card = visibleCard(r, id, deviceId);
  if (card.kind !== 'secret_form' || card.body.once === undefined)
    throw new XinuError('not_found', 'no such form');
  if (card.state !== 'open') throw new XinuError('conflict', 'This form is no longer open.');
  return card;
}

/**
 * The sign-in of Claude Code in the bot's own Mac (R-729): its page, and what that page showed. Both pass through. The page
 * is asked for anew each time, and the code goes to the program that waits for it and stays nowhere here.
 */
export function mountOnce(p: OnceParts): void {
  const look = (id: string, deviceId: string): Form => p.store().readTx((r) => formOf(r, id, deviceId));

  mount<RouteInput, SecretOnceAnswer>('GET /secrets/once/{id}', {
    async prepare({ params }, c) {
      look(params['id'] ?? '', c.deviceId);
      return p.agent().page();
    },
    handle: (_, __, ___, page) => ({ status: 200, response: { page: page as string } }),
  });

  mount<RouteInput<SecretOnceRequest>, { threadId: string }>('POST /secrets/once/{id}', {
    async prepare({ params, body }, c) {
      look(params['id'] ?? '', c.deviceId);
      return p.agent().code(body.value, { signal: new AbortController().signal, progress: () => undefined });
    },
    handle(t, { params }, c) {
      const card = formOf(t, params['id'] ?? '', c.deviceId);
      t.updateCard(card.id, {
        ...{ body: { ...card.body, given: true }, state: 'resolved', resolvedBy: c.deviceId },
      });
      ownerActed(t, c.deviceId, p.clock.now());
      return { status: 200, response: { threadId: card.threadId } };
    },
    after: ({ threadId }) => p.notify(threadId),
    present: () => ({}),
  });
}
