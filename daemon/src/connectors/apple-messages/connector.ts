import type {
  HelperMethod,
  HelperParams,
  HelperResults,
  TextChat,
  TextMessage,
  TextState,
} from '@xinu/proto';
import { ConnectionError } from '../../connections/oauth.ts';
import { findRow } from '../../connections/rows.ts';
import type { Account } from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Helper } from '../../helper/client.ts';
import type { Store } from '../../store/index.ts';
import { type AccountWork, type Under, accountsOf } from '../shared/account-work.ts';
import { APPLE_MESSAGES, people } from './members.ts';

type Reads = Extract<
  HelperMethod,
  `apple.messages.${'search' | 'history' | 'new_since' | 'chats' | 'state' | 'sent'}`
>;
export interface TextParts {
  store: () => Store;
  helper: () => Pick<Helper, 'call'>;
  work: AccountWork;
}
/** Of the chats with exactly these people only so many are looked at: one for each service, as a rule. */
const MOST_OF_ONE = 10;
const MOST_CHATS = 200;

/** What Xinu Host said, as the trouble of the connection where it is one. */
export function troubleIn(e: unknown): unknown {
  if (!(e instanceof XinuError)) return e;
  const reason = e.details?.['reason'];
  if (e.code === 'permission_missing') return new ConnectionError('host_permission');
  if (reason === 'no_store') return new ConnectionError('host_permission');
  // A new macOS can keep the texts in another way. No click of the owner changes that.
  if (reason === 'unknown_layout') return new ConnectionError('bad_answer');
  return e;
}

/** The texts of the Mac on which this runs. Xinu Host reads them, and nothing of them is kept here. */
export class TextConnector {
  readonly #p: TextParts;
  #groups: { account: string; names: { handle: string; name: string }[] } | undefined;

  constructor(p: TextParts) {
    this.#p = p;
  }

  /** The connections of a space that have worked. */
  accounts(space: string): Account[] {
    return this.#p
      .store()
      .readTx((r) => accountsOf(r, APPLE_MESSAGES, space).filter((a) => (a.connection?.inForce ?? 0) > 0));
  }
  /** One of another space is not there, which is all that is told of it. */
  row(id: string, space?: string): Account {
    return this.#p.store().readTx((r) => textRow(r, id, space));
  }

  ask<M extends Reads>(
    a: Account,
    method: M,
    params: HelperParams[M],
    under: Under = {},
  ): Promise<HelperResults[M]> {
    return this.#p.work.at(a, () => this.bare(method, params), under);
  }
  /** For the connection itself, which does not work yet. */
  async bare<M extends Reads>(method: M, params: HelperParams[M]): Promise<HelperResults[M]> {
    try {
      return await this.#p.helper().call(method, params);
    } catch (e) {
      throw troubleIn(e);
    }
  }

  state(a: Account): Promise<TextState> {
    return this.ask(a, 'apple.messages.state', {});
  }
  async chats(a: Account, limit = MOST_CHATS, under: Under = {}): Promise<TextChat[]> {
    return (await this.ask(a, 'apple.messages.chats', { limit }, under)).chats;
  }
  /** The policy reads synchronously. Refresh before judging, never treating a partial list as unique. */
  async readGroupNames(a: Account): Promise<void> {
    this.#groups = undefined;
    const names: { handle: string; name: string }[] = [];
    let evidenceAfter = 0;
    for (;;) {
      try {
        const { chats, nextRow } = await this.ask(a, 'apple.messages.chats', {
          limit: MOST_CHATS,
          evidenceAfter,
        });
        // An older Host may ignore the extra parameter. Never trust a truncated list.
        if (nextRow === undefined) return;
        for (const { chat, name, group, ownerWrote, members } of chats)
          if (group && members.length > 1 && ownerWrote === true && name?.trim())
            names.push({ handle: chat, name });
        if (nextRow === 0) break;
        if (nextRow <= evidenceAfter) return;
        evidenceAfter = nextRow;
      } catch (e) {
        if (e instanceof XinuError && (e.code === 'invalid_argument' || e.code === 'unsupported')) return;
        throw e;
      }
    }
    this.#groups = { account: a.id, names };
  }
  groupNames(account: string): { handle: string; name: string }[] {
    return this.#groups?.account === account ? this.#groups.names : [];
  }
  async chat(a: Account, id: string, under: Under = {}): Promise<TextChat | null> {
    if (id === '') return null;
    const { chats } = await this.ask(a, 'apple.messages.chats', { chat: id, limit: 1 }, under);
    return chats[0] ?? null;
  }
  /** The chats with exactly these people, the newest first. */
  async with(a: Account, handles: readonly string[], under: Under = {}): Promise<TextChat[]> {
    const wanted = people(handles);
    if (wanted.length === 0) return [];
    return (await this.ask(a, 'apple.messages.chats', { handles: wanted, limit: MOST_OF_ONE }, under)).chats;
  }
  /** The newest texts of these chats together, the oldest of them first. */
  async history(
    a: Account,
    chats: readonly string[],
    o: { before?: number; limit: number },
    under: Under = {},
  ): Promise<TextMessage[]> {
    const all: TextMessage[] = [];
    for (const chat of chats)
      all.push(...(await this.ask(a, 'apple.messages.history', { chat, ...o }, under)).messages);
    return all.toSorted((x, y) => x.at - y.at).slice(-o.limit);
  }
}

export function textRow(r: Reader, id: string, space?: string): Account {
  const a = findRow(r, id);
  if (
    a?.kind !== APPLE_MESSAGES ||
    (space !== undefined && a.space !== space) ||
    a.state === 'removing' ||
    (a.connection?.inForce ?? 0) === 0
  )
    throw new XinuError('not_found', 'there is no such connection to Messages');
  return a;
}
