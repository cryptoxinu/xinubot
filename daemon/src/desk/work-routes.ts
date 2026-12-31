import type { CardRecord, SecretOnceAnswer, SecretOnceRequest } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { ownerActed } from '../gateway/owner-act.ts';
import { visibleCard } from '../gateway/routes/cards.ts';
import type { Clock } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Store } from '../store/index.ts';
import type { SystemKeysPort } from '../systems/port.ts';
import type { WorkAgent } from './work-agent.ts';

export interface OnceParts {
  store: () => Store;
  clock: Clock;
  agent: () => Pick<WorkAgent, 'page' | 'code'>;
  notify: (threadId: string) => void;
  /** For a form that keeps what is typed: the key of a system (L41a). Null: there are no systems. */
  keys: () => SystemKeysPort | null;
}
const noSuchForm = (): XinuError => new XinuError('not_found', 'no such form');
type Form = Extract<CardRecord, { kind: 'secret_form' }>;

function keysOf(p: OnceParts): SystemKeysPort {
  const keys = p.keys();
  if (keys === null) throw noSuchForm();
  return keys;
}

/** The form of a program that waits for the owner, while it is open. */
function formOf(r: Reader, id: string, deviceId: string): Form {
  const card = visibleCard(r, id, deviceId);
  if (card.kind !== 'secret_form' || card.body.once === undefined) throw noSuchForm();
  if (card.state !== 'open') throw new XinuError('conflict', 'This form is no longer open.');
  return card;
}

/**
 * Two forms whose value no vault and no bot gets. The key of a system goes to the helper, for its requests to one site.
 *
 * And the sign-in of Claude Code in the bot's own Mac (R-729): its page, and what that page showed. Both pass through. The page
 * is asked for anew each time, and the code goes to the program that waits for it and stays nowhere here.
 */
export function mountOnce(p: OnceParts): void {
  const look = (id: string, deviceId: string): Form => p.store().readTx((r) => formOf(r, id, deviceId));

  mount<RouteInput, SecretOnceAnswer>('GET /secrets/once/{id}', {
    async prepare({ params }, c) {
      // The key of a system has no page: the owner knows where they got it.
      if (look(params['id'] ?? '', c.deviceId).body.keeps === true) throw noSuchForm();
      return p.agent().page();
    },
    handle: (_, __, ___, page) => ({ status: 200, response: { page: page as string } }),
  });

  mount<RouteInput<SecretOnceRequest>, { threadId: string }>('POST /secrets/once/{id}', {
    async prepare({ params, body }, c) {
      const form = look(params['id'] ?? '', c.deviceId);
      if (form.body.keeps === true) return keysOf(p).give(form.id, body.value);
      return p.agent().code(body.value, { signal: new AbortController().signal, progress: () => undefined });
    },
    handle(t, { params }, c) {
      const card = formOf(t, params['id'] ?? '', c.deviceId);
      if (card.body.keeps === true) keysOf(p).given(t, card);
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
