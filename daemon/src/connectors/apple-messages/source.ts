import type { Json, JsonObject, Labels, TextMessage } from '@xinu/proto';
import { findRow } from '../../connections/rows.ts';
import type { Account } from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Trigger } from '../../scheduler/automation.ts';
import type { FoundFiring, Look, TriggerSource, Watch } from '../../scheduler/triggers/port.ts';
import type { Store } from '../../store/index.ts';
import { type Handle, confirmedAudience, isKnown, parseHandle, sourceRef } from '../shared/handles.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import { type MessageFacts, type NewItem, eventOf, filterOf, matches } from '../shared/message-source.ts';
import type { TextConnector } from './connector.ts';
import { APPLE_MESSAGES } from './members.ts';
import { SMS_STARTS_NOTHING, STORE_CHANGED } from './words.ts';

type ByMessage = Trigger & { kind: 'message' };
interface State {
  /** The place in the store, in the words of Xinu Host. Null: it was not looked at yet. */
  cursor: string | null;
  /** When the watch began. After a sign-in Messages fetches the texts of years, and they are new in the store alone. */
  since: number;
  /** The owner was told that an SMS proves nothing. */
  toldOfSms?: true;
}
export interface TextSourceParts {
  clock: Clock;
  store: () => Store;
  texts: TextConnector;
  mask: MaskSecrets;
}
const MOST_AT_ONCE = 100;
/** The clock of whoever wrote may be behind. */
const CLOCKS_MS = 5 * 60_000;

/** New texts as something that starts work (rules 5 and 6). */
export class TextSource implements TriggerSource<ByMessage> {
  readonly #p: TextSourceParts;

  constructor(p: TextSourceParts) {
    this.#p = p;
  }

  everyMinutes(): number {
    return 1;
  }
  begin(): Json {
    return { cursor: null, since: this.#p.clock.now() };
  }
  check(r: Reader, { trigger, space }: Watch<ByMessage>): void {
    const a = findRow(r, trigger.account);
    if (a?.kind !== APPLE_MESSAGES || a.space !== space)
      throw new XinuError('invalid_argument', 'this is no account of Messages', { field: 'trigger.account' });
    filterOf(trigger.filter, 'trigger.filter');
  }

  async poll(w: Watch<ByMessage>, given: Json | null, signal: AbortSignal): Promise<Look> {
    const state = (given ?? this.begin()) as unknown as State;
    const as = { ...state } as unknown as JsonObject;
    const a = this.#p.store().readTx((r) => findRow(r, w.trigger.account));
    // Its card tells the owner. What waits here goes on from its place.
    if (a === null || a.paused || a.state !== 'ok') return { firings: [], state: as };
    const { items, cursor, reset } = await this.#p.texts.ask(
      a,
      'apple.messages.new_since',
      { cursor: state.cursor, limit: MOST_AT_ONCE },
      { signal },
    );
    const next: State = { ...state, cursor };
    if (reset) return { firings: [], state: next as unknown as JsonObject, tells: [STORE_CHANGED] };
    const filter = filterOf(w.trigger.filter, 'trigger.filter');
    const fits = (m: TextMessage, facts: MessageFacts): boolean =>
      matches(filter, facts, m.sender === 'owner');
    const { firings, isUnproved } = this.#p.store().readTx((r) => {
      const all = items
        .filter((m) => m.at >= state.since - CLOCKS_MS && !this.#bringsCode(m))
        .map((m) => ({ m, item: itemOf(r, a, m, this.#p.mask) }));
      const found = all.filter(({ m, item }) => fits(m, item.facts));
      return {
        firings: found.map(({ m, item }) => firingOf(a, m, item)),
        isUnproved: all.some(
          ({ m, item: { facts } }) => !fits(m, facts) && fits(m, { ...facts, authenticated: true }),
        ),
      };
    });
    const tells = isUnproved && state.toldOfSms !== true ? [SMS_STARTS_NOTHING] : [];
    // A look can end early for the size of its answer, so the place says whether there is more.
    return {
      firings,
      state: { ...next, ...(tells.length > 0 ? { toldOfSms: true } : {}) } as unknown as JsonObject,
      ...(tells.length > 0 ? { tells } : {}),
      ...(items.length > 0 && cursor !== state.cursor ? { more: true as const } : {}),
    };
  }
  /** A text that lets somebody in is for the owner alone, and starts nothing. */
  #bringsCode(m: TextMessage): boolean {
    const { codes, links } = this.#p.mask(m.text);
    return codes + links > 0;
  }
}

/** Services write from short numbers and from names, which are no addresses. */
const senderOf = (raw: string): Handle | null =>
  raw === 'owner'
    ? null
    : (parseHandle(raw.includes('@') ? 'email' : 'phone', raw) ?? parseHandle('text_chat', raw));

function itemOf(r: Reader, a: Account, m: TextMessage, mask: MaskSecrets): NewItem {
  const from = senderOf(m.sender);
  const audience = from === null ? null : confirmedAudience(r, a.space, from.value);
  const facts: MessageFacts = {
    // A filter is a question too, so it finds no more than a bot may read.
    ...{
      from,
      to: [],
      subject: '',
      text: mask(m.text).text,
      labels: [],
      hasAttachment: m.notRead.length > 0,
    },
    knownSender: from !== null && isKnown(r, a.space, from.value),
    // Apple vouches for who writes an iMessage. The number that an SMS shows can be made up by whoever sends it.
    ...{ direct: !m.group, mentionsOwner: false, authenticated: m.service === 'imessage' },
    ...(audience === null ? {} : { audience }),
    channel: { kind: 'text_chat', value: m.chat, accountId: a.id },
  };
  return {
    ...{ accountId: a.id, itemId: m.id, dedupeKey: `text:${a.id}:${m.id}` },
    ...{ at: m.at, conversation: m.chat, facts },
  };
}
function firingOf(a: Account, m: TextMessage, item: NewItem): FoundFiring {
  const labels: Labels = {
    ...{ spaces: [a.space], private: true, untrusted: true },
    privateSources: [sourceRef(a.id, m.chat)],
  };
  const event = { ...eventOf('text', item), ref: { channel: 'text', account: a.id, chat: m.chat } };
  return { key: item.dedupeKey, event: event as unknown as JsonObject, labels };
}
