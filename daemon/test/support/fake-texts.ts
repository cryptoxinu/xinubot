import type {
  ErrorCode,
  HelperParams,
  HelperResults,
  Json,
  JsonObject,
  Receipt,
  TextChat,
  TextMessage,
  TextState,
  VaultUseTarget,
} from '@xinu/proto';
import { membersDigest, people } from '../../src/connectors/apple-messages/members.ts';
import { XinuError } from '../../src/errors.ts';
import type { Helper } from '../../src/helper/client.ts';
import type { FixtureMap } from './fake-helper.ts';
import { VaultRefusal } from './fake-refusal.ts';
import type { FakeVault } from './fake-vault.ts';

type Of<T extends 'chats' | 'search' | 'history' | 'new_since' | 'state' | 'send' | 'sent' | 'give'> =
  `apple.messages.${T}`;
type Method = Of<'chats' | 'search' | 'history' | 'new_since' | 'state' | 'send' | 'sent' | 'give'>;
class Says extends Error {
  readonly code: ErrorCode;
  readonly details: JsonObject;
  constructor(code: ErrorCode, details: JsonObject = {}) {
    super(code);
    [this.code, this.details] = [code, details];
  }
}
/** What came of one signed text. */
export interface Taken {
  chat: string;
  text: string;
  actionId: string;
}

/**
 * An invented store of Messages, which answers as Xinu Host does (`TextStore.swift`, `TextDesk.swift`). Nothing of the Mac on
 * which the tests run is opened.
 */
export class InventedTexts {
  readonly chats: TextChat[] = [];
  readonly messages: TextMessage[] = [];
  state: TextState = { reading: 'ok', sending: 'ok' };
  /** What has left, in its order. */
  readonly taken: Taken[] = [];
  /** Every question, by its name. */
  readonly asked: string[] = [];
  now: () => number = () => Date.now();
  /** Runs before a text is handed over: the people of a chat can change meanwhile. */
  before: () => void = () => undefined;
  /** What Xinu Host says after the text was handed over, in the place of its receipt. */
  after: ErrorCode | null = null;
  /** Where the value of a text with a secret in it comes from. */
  vault: FakeVault | null = null;
  /** Messages takes a text and keeps it, as without a network. `ends` says what becomes of it. */
  isOffline = false;
  /** The list cannot be read at the moment before a text is handed over. */
  isBusy = false;
  /** Another store than the one that a place was given for. */
  #store = 1;
  #n = 0;
  readonly #receipts = new Map<string, Receipt | null>();
  readonly #ends = new Map<string, HelperResults[Of<'sent'>]['state']>();

  /** A chat with these people. `own`: the one that the owner has with themself. */
  chat(members: string[], more: Partial<TextChat> = {}): TextChat {
    const group = members.length > 1;
    const c: TextChat = {
      ...{ chat: `any;${group ? '+' : '-'};${group ? `chat${this.chats.length + 1}` : members[0]}` },
      ...{ group, members, service: 'imessage', lastAt: 0, own: false, ...more },
    };
    this.chats.push(c);
    return c;
  }
  /** One text in this chat, now unless it says when. */
  says(c: TextChat, text: string, more: Partial<TextMessage> = {}): TextMessage {
    const m: TextMessage = {
      ...{ id: `text-${++this.#n}`, chat: c.chat, group: c.group, members: c.members },
      ...{ sender: c.members[0] ?? 'owner', text, at: this.now(), service: c.service, notRead: [], ...more },
    };
    this.messages.push(m);
    c.lastAt = Math.max(c.lastAt, m.at);
    return m;
  }
  /** Messages begins a new store, as after a new sign-in there. */
  begins(): void {
    this.#store += 1;
  }

  /** What became of a text that Messages has kept. */
  ends(actionId: string, state: 'sent' | 'not_delivered'): void {
    this.#ends.set(actionId, state);
  }
  #sent({ actionId, chat }: HelperParams[Of<'sent'>]): HelperResults[Of<'sent'>] {
    const receipt = this.#receipts.get(actionId);
    const state = this.#ends.get(actionId) ?? (receipt == null ? 'not_found' : 'sent');
    if (state !== 'sent') return { state };
    return { state, receipt: receipt ?? { level: 'read_back', ref: { chat }, at: this.now() } };
  }

  #answer(method: Method, params: unknown): unknown {
    this.asked.push(method.slice('apple.messages.'.length));
    if (method === 'apple.messages.state') return { ...this.state };
    if (method === 'apple.messages.sent') return this.#sent(params as HelperParams[Of<'sent'>]);
    if (method === 'apple.messages.send') return this.#send(params as HelperParams[Of<'send'>]);
    if (method === 'apple.messages.give') return this.#give(params as HelperParams[Of<'give'>]);
    this.#open();
    if (method === 'apple.messages.chats') return this.#chats(params as HelperParams[Of<'chats'>]);
    if (method === 'apple.messages.new_since') return this.#newSince(params as HelperParams[Of<'new_since'>]);
    if (method === 'apple.messages.search') {
      const { text, chat, after = 0, before = Infinity, limit } = params as HelperParams[Of<'search'>];
      const words = text.toLowerCase().split(/\s+/);
      const messages = this.messages
        .filter((m) => (chat === undefined || m.chat === chat) && m.at >= after && m.at < before)
        .filter((m) => words.every((w) => m.text.toLowerCase().includes(w)))
        .toSorted((a, b) => b.at - a.at)
        .slice(0, limit);
      return { messages };
    }
    const { chat, before = Infinity, limit } = params as HelperParams[Of<'history'>];
    if (!this.chats.some((c) => c.chat === chat)) throw new Says('not_found');
    const messages = this.messages.filter((m) => m.chat === chat && m.at < before).slice(-limit);
    return { messages };
  }
  #open(): void {
    const { reading } = this.state;
    if (reading === 'permission_missing') throw new Says('permission_missing');
    if (reading !== 'ok') throw new Says('unsupported', { reason: reading });
  }
  legacy = false;
  #chats({ handles, chat, limit, evidenceAfter }: HelperParams[Of<'chats'>]): HelperResults[Of<'chats'>] {
    if (evidenceAfter !== undefined) {
      if (this.legacy) throw new XinuError('invalid_argument', 'unknown parameter');
      const end = evidenceAfter + limit;
      return { chats: this.chats.slice(evidenceAfter, end), nextRow: end < this.chats.length ? end : 0 };
    }
    const wanted = handles === undefined ? null : people(handles).join('\n');
    const chats = this.chats
      .filter((c) => chat === undefined || c.chat === chat)
      .filter((c) => wanted === null || people(c.members).join('\n') === wanted)
      .toSorted((a, b) => b.lastAt - a.lastAt)
      .slice(0, limit);
    return { chats };
  }
  #newSince({ cursor, limit }: HelperParams[Of<'new_since'>]): HelperResults[Of<'new_since'>] {
    const at = (n: number): string => `${this.#store}:${n}`;
    const [store, place] = (cursor ?? '').split(':');
    const isReset = cursor !== null && store !== String(this.#store);
    if (cursor === null || isReset) return { items: [], cursor: at(this.messages.length), reset: isReset };
    const items = this.messages.slice(Number(place), Number(place) + limit);
    return { items, cursor: at(Number(place) + items.length), reset: false };
  }
  #mayGo(): void {
    const { sending } = this.state;
    if (sending === 'host_locked') throw new Says('host_locked');
    if (sending === 'not_proven') throw new Says('unsupported', { reason: 'not_proven' });
    if (sending !== 'ok') throw new Says('permission_missing', { reason: sending });
  }
  #send({ content, payload, authority }: HelperParams[Of<'send'>]): Receipt {
    this.#mayGo();
    this.before();
    if (this.isBusy) throw new Says('tool_failed', { left: false });
    const target = content.target as { chat: string; membersDigest: string };
    const chat = this.chats.find((c) => c.chat === target.chat);
    if (chat === undefined) throw new Says('not_found');
    if (membersDigest(chat.members) !== target.membersDigest) throw new Says('approval_mismatch');
    const { actionId } = JSON.parse(authority.body) as { actionId: string };
    if (this.#receipts.has(actionId)) throw new Says('conflict');
    return this.#handOver(chat, actionId, Buffer.from(payload, 'base64').toString('utf8'));
  }
  /** As `give` of `TextDesk.swift`: the value goes from the vault into the text, and the answer has nothing of it. */
  #give({ use, id, chat: name, standIn }: HelperParams[Of<'give'>]): Receipt {
    this.#mayGo();
    const { place } = use.content.target as unknown as VaultUseTarget;
    const chat = this.chats.find((c) => c.chat === name);
    if (chat === undefined) throw new Says('not_found');
    if (place.kind !== 'person' || people(chat.members).join('\n') !== people([place.handle]).join('\n'))
      throw new Says('approval_mismatch');
    if (this.#receipts.has(id)) throw new Says('conflict');
    const words = Buffer.from(use.payload, 'base64').toString('utf8');
    const parts = words.slice(words.indexOf('\n\n') + 2).split(standIn);
    if (parts.length !== 2) throw new Says('invalid_argument');
    try {
      const [field] = (this.vault ?? this.#noVault()).releases.release(use).fields;
      return this.#handOver(chat, id, parts.join(field?.value ?? ''));
    } catch (e) {
      throw e instanceof VaultRefusal ? new Says(e.code) : e;
    }
  }
  #noVault(): never {
    throw new Says('unsupported');
  }
  #handOver(chat: TextChat, actionId: string, text: string): Receipt {
    this.#receipts.set(actionId, null);
    this.taken.push({ chat: chat.chat, text, actionId });
    if (this.isOffline) {
      this.#ends.set(actionId, 'waiting');
      return { level: 'submitted', ref: { chat: chat.chat, unseen: true }, at: this.now() };
    }
    const { id, at } = this.says(chat, text, { sender: 'owner' });
    if (this.after !== null) throw new Says(this.after);
    const receipt: Receipt = { level: 'read_back', ref: { chat: chat.chat, messageId: id }, at };
    this.#receipts.set(actionId, receipt);
    return receipt;
  }

  /** For the Xinu Host that a whole daemon has. */
  readonly fixtures: FixtureMap = Object.fromEntries(
    (['chats', 'search', 'history', 'new_since', 'state', 'send', 'sent', 'give'] as const).map((name) => [
      `apple.messages.${name}`,
      (params: Json) => {
        try {
          return this.#answer(`apple.messages.${name}`, params) as Json;
        } catch (e) {
          if (e instanceof Says) return { error: e.code, details: e.details };
          throw e;
        }
      },
    ]),
  );
  /** For a part of the daemon alone, with the errors as the client of the daemon gives them. */
  readonly helper: Pick<Helper, 'call'> = {
    call: (method, params) =>
      new Promise((resolve) => resolve(this.#answer(method as Method, params))).catch((e: unknown) => {
        throw e instanceof Says ? new XinuError(e.code, 'as Xinu Host says', e.details) : e;
      }) as never,
  };
}
