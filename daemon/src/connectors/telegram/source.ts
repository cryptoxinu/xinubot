import type { Json, JsonObject, Labels } from '@xinu/proto';
import { findRow } from '../../connections/rows.ts';
import type { Account } from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Trigger } from '../../scheduler/automation.ts';
import type { StillTrue } from '../../scheduler/registries.ts';
import type { FoundFiring, Look, TriggerSource, Watch } from '../../scheduler/triggers/port.ts';
import type { Store } from '../../store/index.ts';
import { isKnown, sourceRef } from '../shared/handles.ts';
import { type MessageFacts, type NewItem, eventOf, filterOf, matches } from '../shared/message-source.ts';
import { TELEGRAM } from './account.ts';
import type { TelegramMessage } from './backend.ts';
import { messageIn, newestSeq } from './bot/store.ts';
import type { TelegramConnector } from './connector.ts';

type ByMessage = Trigger & { kind: 'message' };
interface State {
  /** The last message that was looked at, in the numbers of the back end. */
  cursor: string;
}
export interface TelegramSourceParts {
  store: () => Store;
  telegram: TelegramConnector;
}

const keyOf = (account: string, m: Pick<TelegramMessage, 'chat' | 'id'>): string =>
  `telegram:${account}:${m.chat}:${m.id}`;

/** New messages as something that starts work (rule 5). It is asked when one has come, and asks the service nothing. */
export class TelegramSource implements TriggerSource<ByMessage> {
  readonly #p: TelegramSourceParts;

  constructor(p: TelegramSourceParts) {
    this.#p = p;
  }

  everyMinutes(): null {
    return null;
  }
  begin(r: Reader): Json {
    return { cursor: String(newestSeq(r)) };
  }
  check(r: Reader, { trigger, space }: Watch<ByMessage>): void {
    const a = findRow(r, trigger.account);
    if (a?.kind !== TELEGRAM || a.space !== space)
      throw new XinuError('invalid_argument', 'this is no Telegram account', { field: 'trigger.account' });
    filterOf(trigger.filter, 'trigger.filter');
  }

  /** Each look has at most a hundred messages, so that no chat ever gives more at once. */
  async poll(w: Watch<ByMessage>, given: Json | null): Promise<Look> {
    const state = (given as unknown as State | null) ?? {
      cursor: String(this.#p.store().readTx((r) => newestSeq(r))),
    };
    const a = this.#p.store().readTx((r) => findRow(r, w.trigger.account));
    const as = { ...state } as JsonObject;
    // Its card tells the owner. What waits here goes on from its place.
    if (a === null || a.paused || a.state !== 'ok') return { firings: [], state: as };
    const { items, cursor, more } = await this.#p.telegram.of(a).newSince(a, state.cursor);
    const filter = filterOf(w.trigger.filter, 'trigger.filter');
    const firings = this.#p.store().readTx((r) =>
      items
        .map((m) => ({ m, item: itemOf(r, a, m) }))
        .filter(({ m, item }) => matches(filter, item.facts, m.sender === 'owner'))
        .map(({ m, item }) => firingOf(a, m, item)),
    );
    return { firings, state: { cursor }, ...(more ? { more } : {}) };
  }

  /** A message that its writer has deleted, or that was set aside, starts nothing any more. */
  recheck(r: Reader, w: Watch<ByMessage>, keys: readonly string[], when: 'start' | 'delivery'): StillTrue {
    if (when === 'delivery') return { keys: [...keys] };
    return {
      keys: keys.filter((key) => {
        const [, account = '', chat = '', id = ''] = key.split(':');
        return account === w.trigger.account && messageIn(r, account, chat, id) !== null;
      }),
    };
  }
}

function itemOf(r: Reader, a: Account, m: TelegramMessage): NewItem {
  const from = m.sender === 'owner' ? null : m.sender;
  const facts: MessageFacts = {
    ...{ from, to: [], subject: '', text: m.text, labels: [], hasAttachment: m.hasAttachment },
    knownSender: from !== null && isKnown(r, a.space, from.value),
    // The number is the service's own word for who wrote. A name says nothing.
    ...{ direct: true, mentionsOwner: false, authenticated: true },
    channel: { kind: 'text_chat', value: m.chat, accountId: a.id },
  };
  return {
    ...{ accountId: a.id, itemId: m.id, dedupeKey: keyOf(a.id, m) },
    ...{ at: m.at, conversation: m.chat, facts },
  };
}
function firingOf(a: Account, m: TelegramMessage, item: NewItem): FoundFiring {
  const labels: Labels = {
    ...{ spaces: [a.space], private: true, untrusted: true },
    privateSources: [sourceRef(a.id, m.chat)],
  };
  const event = { ...eventOf('text', item), ref: { ...m.ref } };
  return { key: item.dedupeKey, event: event as unknown as JsonObject, labels };
}
