import type { JsonObject } from '@xinu/proto';
import { findRow } from '../../connections/rows.ts';
import type { Account, Credentials } from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import {
  AccountWork,
  type Under,
  type WorkParts,
  accountsOf,
  reasonIn as reasonOf,
} from '../shared/account-work.ts';
import { type Query, eachOf, isObject, listIn, objectIn, pageIn, textIn } from '../shared/api-reader.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import type { SentWords } from '../shared/sent.ts';
import { accessOf, configOf, endBefore, endLeft } from './access.ts';
import { type ReadOptions, type SlackApi, SlackBusy, SlackRefused, SlackRoomGone, cursorIn } from './api.ts';
import { Membership } from './membership.ts';
import { callsMany, idsIn, readable } from './text.ts';
import {
  type Conversation,
  type Person,
  type RawMessage,
  type Read,
  type SlackChannel,
  type SlackMessage,
  atOf,
  compareTs,
  isConversation,
  isTs,
  newestOf,
  tsAt,
} from './types.ts';

export type * from './types.ts';
export { isTs, tsAt } from './types.ts';
export { type Under, WasStopped, needsOwner, reasonIn } from '../shared/account-work.ts';
export { configOf } from './access.ts';

export interface SlackParts extends WorkParts {
  api: SlackApi;
  mask: MaskSecrets;
}

interface ListOptions extends ReadOptions {
  /** So many conversations are read at most, in pages of `page`. */
  most?: number;
  page?: number;
}

/** Of one workspace. Whoever is in more has the rest left out, and is told so. */
const MOST_CONVERSATIONS = 2000;
export const LIST_LIMIT =
  'Slack returned only part of the conversation list (up to 2,000), so other conversations may be missing.';
/** Somebody who looks for one by its name is not kept to the list: so many are gone through, in the largest pages. */
const MOST_SEARCHED = 10_000;
const LARGEST_PAGE = 999;
/** So many of those that match are shown. Whoever sees more than they can read types on. */
const MOST_FOUND = 40;
/** While somebody types, each letter asks again. Slack is asked once for so long. */
const SEARCH_LASTS_MS = 60_000;
const MOST_REPLIES = 1000;
/** Of a thread that is longer than one page, at least so many of the newest replies are read, and one page at most. */
const NEWEST = 100;
const PAGE = 200;
/** So many questions find the newest replies of any thread, however unevenly they came. */
const MOST_LOOKS = 40;
const AT_ONCE = 5;
const NAME_LASTS_MS = 10 * 60_000;
/** Whether somebody is a guest is known for so long, or a draft, its yes and its post would ask of each three times. */
const KIND_LASTS_MS = 60_000;
const MOST_NAMES = 10_000;
/** The profiles of more people than this are read from the list of all. */
const MOST_ONE_BY_ONE = 50;
const OPEN = { types: 'public_channel,private_channel,mpim,im', exclude_archived: 'true' } as const;
/** Slack writes these when somebody comes into a room, the second of them in a private one of old. */
const CAME: ReadonlySet<string> = new Set(['channel_join', 'group_join']);
/** Slack writes these for what somebody said. Everything else with a `subtype` is a notice, such as that somebody joined. */
const SAID: ReadonlySet<string> = new Set([
  '',
  'thread_broadcast',
  'file_share',
  'bot_message',
  'me_message',
]);

interface Inventory {
  all: Conversation[];
  isWhole: boolean;
}
/** The sign-in of an account. What was read under another one says nothing of this one. */
const signInOf = (a: Account): string => `${a.id}/${a.generation}/${a.binding}/${a.connection?.inForce}`;
/** As somebody types it: without capitals and without what stands over a letter. */
const plain = (s: string): string => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

export const isSlack = (a: Account): boolean => a.kind === 'slack';
/** The workspace of this id, in this space. Whether another space has it is not told. */
export function slackRow(r: Reader, id: string, space?: string): Account {
  const a = findRow(r, id);
  if (a === null || !isSlack(a) || (space !== undefined && a.space !== space))
    throw new XinuError('not_found', 'there is no such Slack account in this space');
  return a;
}
const notThere = (): XinuError => new XinuError('not_found', 'there is no such conversation in this account');
export class MembershipUncertain extends XinuError {
  constructor() {
    super('policy_blocked', 'Slack could not confirm membership. Try again later.');
  }
}
export class MessageUncertain extends XinuError {
  constructor() {
    super('provider_error', 'Slack could not confirm the message. Try again later.');
  }
}
export const mustBeConversation = (id: string): void => {
  if (!isConversation(id)) throw notThere();
};
export const mustBeTs = (ts: string): void => {
  if (!isTs(ts)) throw new XinuError('not_found', 'there is no such message in this conversation');
};
/** Of a reply with the first message of its thread at the end, as an answer to it goes there. */
export const refOfMessage = (
  account: string,
  { channelId, ts, threadTs }: Pick<SlackMessage, 'channelId' | 'ts' | 'threadTs'>,
): string => [account, channelId, ts, ...(threadTs === null ? [] : [threadTs])].join('/');

/** Reads the Slack workspaces of the owner, as the owner. Nothing here posts, marks as read or shows that somebody types. */
export class SlackConnector {
  readonly kind = 'slack';
  readonly #p: SlackParts;
  readonly #work: AccountWork;
  readonly #people = new Map<string, { person: Person; at: number }>();
  readonly #rooms = new Map<string, Membership>();
  /** The conversations of each account as a search went through them last. */
  readonly #searched = new Map<string, { key: string; at: number; found: Promise<Inventory> }>();

  constructor(p: SlackParts) {
    [this.#p, this.#work] = [p, new AccountWork(p)];
  }
  get api(): SlackApi {
    return this.#p.api;
  }

  accounts(space: string): Account[] {
    return this.#p.store().readTx((r) => accountsOf(r, 'slack', space));
  }
  at<T>(a: Account, work: (c: Credentials) => Promise<T>, o: Under = {}): Promise<T> {
    return this.#work.at(a, work, o);
  }
  /** For a change: whatever fails, it is not asked a second time. */
  async once<T>(a: Account, work: (c: Credentials) => Promise<T>, o: Under = {}): Promise<T> {
    try {
      return await this.#p.connections().use(a.id, a.space, work, o.signal, o.signIn ?? o.binding);
    } catch (e) {
      const reason = reasonOf(e);
      if (reason !== null) this.#p.connections().reportFailure(a.id, reason);
      throw e;
    }
  }

  // -- For the tool

  async channels(a: Account, text = '', limit = 50, o?: Under): Promise<SlackChannel[]> {
    return (await this.channelList(a, text, limit, o)).items;
  }
  async channelList(
    a: Account,
    text = '',
    limit = 50,
    o?: Under,
  ): Promise<{ items: SlackChannel[]; isWhole: boolean }> {
    return this.at(
      a,
      async (c) => {
        const id = text.trim();
        const refused = new Set<string>();
        const direct = isConversation(id);
        const { all, isWhole } = direct
          ? { all: await this.byId(c, a, [id], refused), isWhole: refused.size === 0 }
          : await this.joined(c, a);
        const wanted = id.toLowerCase();
        const named = await this.named(c, a, all);
        // A direct check can confirm a departure while a DM waits for its name.
        const rooms = this.#membership(a);
        const current = named.filter((x) => rooms.isPresent(x.id));
        const items = current
          .filter((x) => wanted === '' || x.name.toLowerCase().includes(wanted) || x.id === text.trim())
          .sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0))
          .slice(0, limit)
          .map((x) => this.#channelOf(a, x));
        // A room confirmed while we waited is missing from this inventory. A lookup by id only speaks for itself.
        const complete = isWhole && current.length === named.length;
        return { items, isWhole: complete && (direct || rooms.covers(new Set(current.map((x) => x.id)))) };
      },
      o,
    );
  }
  /** Conversations by a part of their name, those among them that are too many for the list. */
  async find(a: Account, text: string): Promise<{ items: SlackChannel[]; isWhole: boolean }> {
    const wanted = plain(text.trim().replace(/^[#@]/, ''));
    if (wanted === '') return { items: [], isWhole: true };
    const { all, isWhole } = await this.#searchable(a);
    const rooms = this.#membership(a);
    const items = all
      .filter((x) => rooms.isPresent(x.id))
      .map((x) => ({ x, name: plain(x.name) }))
      .filter(({ name }) => name.includes(wanted))
      // What begins like it comes first, and then the shortest: it is the one that was typed the furthest.
      .sort(
        (m, n) =>
          Number(n.name.startsWith(wanted)) - Number(m.name.startsWith(wanted)) ||
          m.name.length - n.name.length ||
          (m.name < n.name ? -1 : 1),
      )
      .slice(0, MOST_FOUND)
      .map(({ x }) => this.#channelOf(a, x));
    return { items, isWhole };
  }
  #searchable(a: Account): Promise<Inventory> {
    const key = signInOf(a);
    const now = this.#p.clock.now();
    const kept = this.#searched.get(a.id);
    if (kept?.key === key && kept.at > now - SEARCH_LASTS_MS) return kept.found;
    const found = this.at(a, async (c) => {
      const { all, isWhole } = await this.joined(c, a, { most: MOST_SEARCHED, page: LARGEST_PAGE });
      await this.#learnNames(
        c,
        a,
        all.flatMap((x) => x.user ?? []),
      );
      return { all: await this.named(c, a, all), isWhole };
    });
    const mine = { key, at: now, found };
    this.#searched.set(a.id, mine);
    // One that failed is not kept, so the next letter asks again.
    found.catch(() => {
      if (this.#searched.get(a.id) === mine) this.#searched.delete(a.id);
    });
    return found;
  }
  /** One list names everybody of the workspace, where a question for each would take minutes. */
  async #learnNames(c: Credentials, a: Account, ids: readonly string[]): Promise<void> {
    const since = this.#p.clock.now() - NAME_LASTS_MS;
    const isKnown = (id: string): boolean =>
      (this.#people.get(`${a.id}/${a.binding}/${id}`)?.at ?? -Infinity) > since;
    if (ids.filter((id) => !isKnown(id)).length <= MOST_ONE_BY_ONE) return;
    try {
      await this.#everybody(c, a, new Set(ids));
    } catch (e) {
      // Without it some direct messages are called by their id. The channels are found all the same.
      if (!(e instanceof SlackBusy) && !(e instanceof SlackRefused)) throw e;
    }
  }
  async #everybody(c: Credentials, a: Account, wanted: ReadonlySet<string>): Promise<Person[]> {
    const own = configOf(a).workspaceId ?? '';
    const { items } = await this.api.all(
      ...([c, a.id, 'users.list', 'members', { limit: LARGEST_PAGE }, { most: MOST_NAMES }] as const),
    );
    const found = items.map((x) => personIn(x, own)).filter((x) => wanted.has(x.id));
    for (const person of found) this.keep(a, person);
    return found;
  }
  async history(
    a: Account,
    channelId: string,
    q: { afterTs?: string; beforeTs?: string; limit: number },
    o?: Under,
  ): Promise<SlackMessage[]> {
    return this.at(
      a,
      async (c) => {
        const of = await this.open(c, a, channelId);
        const page = await this.historyPage(c, a, {
          ...{ channel: channelId, limit: q.limit, latest: q.beforeTs, oldest: q.afterTs },
        });
        return (await this.read(c, a, of, saidIn(page))).map(shownOf);
      },
      o,
    );
  }
  /**
   * One page of what stands in a room. Slack says there, though not always, when somebody came in: so a way back shows
   * here that no look has seen.
   */
  async historyPage(
    c: Credentials,
    a: Account,
    q: Query & { channel: string },
    o?: ReadOptions,
  ): Promise<JsonObject> {
    const page = await this.#p.api.read(c, a.id, 'conversations.history', q, o);
    const { ownerUserId = '' } = configOf(a);
    const came = listIn(page, 'messages')
      .filter((m) => CAME.has(textIn(m, 'subtype')) && textIn(m, 'user') === ownerUserId)
      .map((m) => textIn(m, 'ts'))
      .filter(isTs);
    if (ownerUserId !== '' && came.length > 0) {
      const { store, clock } = this.#p;
      const joined = atOf(came.reduce(newestOf));
      store().tx((t) => endBefore(t, clock, a, q.channel, joined));
    }
    return page;
  }
  /** The first message of the thread and the newest of its replies, oldest first, and how many lie between them. */
  async thread(
    a: Account,
    channelId: string,
    threadTs: string,
    limit: number,
    o?: Under,
  ): Promise<{ messages: SlackMessage[]; leftOut: number | null }> {
    const { all, leftOut } = await this.at(
      a,
      async (c) => this.threadOf(c, a, await this.open(c, a, channelId), threadTs),
      o,
    );
    const [first, ...rest] = all.map(shownOf);
    if (first === undefined) throw new XinuError('not_found', 'there is no such thread in this conversation');
    const newest = limit > 1 ? rest.slice(-(limit - 1)) : [];
    const cut = rest.length - newest.length;
    return { messages: [first, ...newest], leftOut: leftOut === null ? null : leftOut + cut };
  }
  async search(
    a: Account,
    query: string,
    limit: number,
    o?: Under,
  ): Promise<{ items: SlackMessage[]; isWhole: boolean }> {
    return this.at(
      a,
      async (c) => {
        const { all, isWhole } = await this.joined(c, a);
        const mine = new Map(all.map((x) => [x.id, x]));
        const page = await this.#p.api.read(c, a.id, 'search.messages', {
          ...{ query, count: 100, sort: 'timestamp', sort_dir: 'desc' },
        });
        const matches = listIn(objectIn(page, 'messages'), 'matches');
        if (!isWhole) {
          const ids = matches
            .map((m) => textIn(objectIn(m, 'channel'), 'id'))
            .filter((id) => isConversation(id) && !mine.has(id) && this.#accessOf(a, id) !== 'none');
          for (const of of await this.byId(c, a, ids)) mine.set(of.id, of);
        }
        const hits = matches.flatMap((m) => {
          // What the owner has not joined, has left or has switched off is dropped before anything is made of it.
          const of = mine.get(textIn(objectIn(m, 'channel'), 'id'));
          if (of === undefined || this.#accessOf(a, of.id) === 'none' || !isTs(textIn(m, 'ts'))) return [];
          return [{ of, raw: withThread(m) }];
        });
        const found: SlackMessage[] = [];
        for (const { of, raw } of hits.slice(0, limit))
          found.push(...(await this.read(c, a, of, [raw])).map(shownOf));
        return { items: found, isWhole };
      },
      o,
    );
  }

  // -- For code that holds the credentials already

  #membership(a: Account): Membership {
    const key = signInOf(a);
    const rooms = this.#rooms.get(key) ?? new Membership();
    this.#rooms.set(key, rooms);
    return rooms;
  }

  /** Every conversation that the owner is in, those that they have switched off among them. */
  async joined(
    c: Credentials,
    a: Account,
    o: ListOptions = {},
  ): Promise<{ all: Conversation[]; isWhole: boolean }> {
    const rooms = this.#membership(a);
    const request = rooms.request();
    // A listed room speaks for its own page. An omission is only as fresh as the first successful page.
    const own = configOf(a).workspaceId ?? '';
    const listed: Conversation[] = [];
    let first: number | undefined;
    const { most = MOST_CONVERSATIONS, page: limit } = o;
    const query = limit === undefined ? OPEN : { ...OPEN, limit };
    const page = await this.#p.api.all(c, a.id, 'users.conversations', 'channels', query, {
      ...{ ...o, most },
      onLine: request.onLine,
      onPage(items) {
        first ??= request.order;
        for (const item of items) {
          const of = conversationIn(item, own, true);
          if (!of?.isMember || of.isArchived) continue;
          rooms.joined(of.id, request.order);
          listed.push(of);
        }
      },
    });
    // Another check can report a departure while later pages are in flight.
    const all = listed.filter((of) => rooms.isPresent(of.id));
    // An unidentified or contradictory row leaves omissions unresolved.
    if (!page.isWhole || listed.length !== page.items.length) return { all, isWhole: false };
    const there = new Set(listed.map((x) => x.id));
    const current = rooms.inventory(there, first ?? request.order, (isThere) => this.#endLeft(a, isThere));
    return { all, isWhole: current && all.length === listed.length };
  }
  /** A conversation named by id need not occur in the first pages. Slack must still confirm membership. */
  async byId(
    c: Credentials,
    a: Account,
    ids: readonly string[],
    refused?: Set<string>,
    o: ReadOptions = {},
  ): Promise<Conversation[]> {
    const found: Conversation[] = [];
    for (const id of new Set(ids)) {
      try {
        const of = await this.conversation(c, a, id, o);
        if (of.isMember && !of.isArchived) found.push(of);
      } catch (e) {
        if (e instanceof SlackRoomGone) continue;
        if (!(e instanceof XinuError) || (e.code !== 'policy_blocked' && e.code !== 'not_found')) throw e;
        refused?.add(id);
      }
    }
    return found;
  }
  /** One conversation as it is now, whether or not anybody may read it. */
  async conversation(c: Credentials, a: Account, id: string, o: ReadOptions = {}): Promise<Conversation> {
    mustBeConversation(id);
    const rooms = this.#membership(a);
    const request = rooms.request();
    const query = { channel: id, include_num_members: 'true' };
    const options = { ...o, onLine: request.onLine };
    const left = (): void => {
      c.signal?.throwIfAborted();
      // A newer answer says that the owner is in it.
      if (!rooms.left(id, request.order, () => this.#endLeft(a, (other) => other !== id)))
        throw new MembershipUncertain();
    };
    let said: JsonObject;
    try {
      said = await this.#p.api.read(c, a.id, 'conversations.info', query, options);
    } catch (e) {
      if (!(e instanceof SlackRoomGone)) throw e;
      // One such answer may be a slip of Slack, and it would end what the owner signed. So it has to say it twice.
      try {
        await this.#p.api.read(c, a.id, 'conversations.members', { channel: id, limit: 1 }, options);
      } catch (again) {
        if (again instanceof SlackRoomGone) left();
        throw again;
      }
      throw new MembershipUncertain();
    }
    const channel = objectIn(said, 'channel');
    if (channel === undefined || textIn(channel, 'id') !== id) throw new MembershipUncertain();
    const of = conversationIn(channel, configOf(a).workspaceId ?? '', false);
    if (of === null) throw new MembershipUncertain();
    // A profile lookup can stall. Record membership before naming and masking the conversation.
    const present = of.isMember && !of.isArchived;
    if (!present) left();
    else if (!rooms.joined(id, request.order)) throw new MembershipUncertain();
    const [named = of] = await this.named(c, a, [of]);
    if (rooms.isPresent(id) !== present) throw new MembershipUncertain();
    return named;
  }
  /** The same, for whoever wants to read it. */
  async open(c: Credentials, a: Account, id: string, o?: ReadOptions): Promise<Conversation> {
    mustBeConversation(id);
    this.mustBeOn(a, id);
    const of = await this.conversation(c, a, id, o);
    if (!of.isMember)
      throw new XinuError('policy_blocked', 'the owner is not in this conversation, so it is not read');
    return of;
  }
  mustBeOn(a: Account, id: string): void {
    if (this.#accessOf(a, id) === 'none')
      throw new XinuError('policy_blocked', 'the owner has closed this conversation to bots');
  }
  /**
   * The first message of a thread and its newest replies: all of them, or at least the last hundred. `leftOut`: so many
   * replies lie between the first message and the next one here. Null: some do, and Slack did not say how many.
   */
  async threadOf(
    c: Credentials,
    a: Account,
    of: Conversation,
    threadTs: string,
    previous?: readonly Read[],
  ): Promise<{ all: Read[]; leftOut: number | null }> {
    const begin = await this.#replies(c, a, of, threadTs, { most: PAGE });
    if (textIn(begin.items[0], 'ts') !== threadTs)
      throw new XinuError('not_found', 'there is no such thread in this conversation');
    if (begin.isWhole) return { all: await this.read(c, a, of, begin.items.filter(isSaid)), leftOut: 0 };
    const root = begin.items.find((m) => textIn(m, 'ts') === threadTs);
    if (root === undefined) throw new XinuError('provider_error', 'Slack did not say how this thread began');
    const { newest, isNext } = await this.#newestReplies(
      c,
      a,
      of,
      root,
      begin.items,
      previous !== undefined && previous.length > 2 * PAGE ? previous.at(-NEWEST - 1)?.ts : undefined,
    );
    const raw = [...(isNext ? begin.items : [root]), ...newest];
    const count = Number(root['reply_count'] ?? 0) || 0;
    const between = count - newest.length;
    return {
      all: await this.read(c, a, of, raw.filter(isSaid)),
      leftOut: isNext ? 0 : between > 0 ? between : null,
    };
  }
  /**
   * Slack gives the oldest replies of a time first and has no way to ask for the newest. So the time is halved until all
   * that was written since then fits on one page. `isNext`: these follow right after `begin`.
   */
  async #newestReplies(
    c: Credentials,
    a: Account,
    of: Conversation,
    root: RawMessage,
    begin: readonly RawMessage[],
    nearEnd?: string,
  ): Promise<{ newest: RawMessage[]; isNext: boolean }> {
    const threadTs = textIn(root, 'ts');
    const latest = textIn(root, 'latest_reply');
    const lastOf = (all: readonly RawMessage[], from: string): string =>
      all.map((m) => textIn(m, 'ts')).reduce(newestOf, from);
    const end = lastOf(begin, threadTs);
    // More than one page stands after `early`; what stands after `late` is on one page.
    // Keep Slack's full precision. Hundreds of replies can have the same millisecond.
    const micros = (ts: string): bigint => BigInt(ts.replace('.', ''));
    let early = micros(end);
    let late = micros(isTs(latest) ? latest : tsAt(this.#p.clock.now()));
    let newest: RawMessage[] = [];
    // On the next look, try the previous boundary first. Slack still supplies the newest words.
    let after =
      nearEnd !== undefined && compareTs(nearEnd, end) > 0 && isTs(latest) && compareTs(nearEnd, latest) < 0
        ? nearEnd
        : end;
    for (let n = 0; n < MOST_LOOKS; n += 1) {
      const page = await this.#replies(c, a, of, threadTs, { after, most: PAGE });
      const items = page.items.filter((m) => textIn(m, 'ts') !== threadTs);
      if (page.isWhole) {
        if (after === end) return { newest: items, isNext: true };
        if (items.length > newest.length) newest = items;
        if (newest.length >= NEWEST) break;
        late = micros(after);
      } else {
        // The last item of a full page may be just one reply short of the end.
        early = micros(after);
      }
      const middle = (early + late) / 2n;
      if (middle <= early) break;
      after = `${middle / 1_000_000n}.${String(middle % 1_000_000n).padStart(6, '0')}`;
    }
    if (newest.length === 0)
      throw new XinuError('provider_error', 'Slack did not say which replies of this thread are the newest');
    return { newest, isNext: false };
  }
  /**
   * All of a thread, for whoever must miss no reply after `after`. `upTo`: more stands there than is read at once, and of what is new
   * everything up to here is among it. Null: all of it is.
   */
  async threadSince(
    c: Credentials,
    a: Account,
    of: Conversation,
    threadTs: string,
    after: string,
    o: ReadOptions = {},
  ): Promise<{ all: Read[]; upTo: string | null }> {
    const first = await this.#replies(c, a, of, threadTs, { ...o, most: MOST_REPLIES });
    if (first.isWhole) return { all: await this.read(c, a, of, first.items.filter(isSaid), o), upTo: null };
    // Slack gives the oldest first, so what is new is asked for by itself.
    const fresh = await this.#replies(c, a, of, threadTs, { ...o, after, most: MOST_REPLIES });
    const upTo = fresh.isWhole ? null : fresh.items.map((m) => textIn(m, 'ts')).reduce(newestOf, after);
    if (upTo === after)
      throw new XinuError('provider_error', 'Slack did not say which replies stand in this thread');
    const raw = new Map([...first.items, ...fresh.items].map((m) => [textIn(m, 'ts'), m]));
    return { all: await this.read(c, a, of, [...raw.values()].filter(isSaid), o), upTo };
  }
  #replies(
    c: Credentials,
    a: Account,
    of: Conversation,
    threadTs: string,
    { after, ...q }: { after?: string; most: number } & ReadOptions,
  ): Promise<{ items: RawMessage[]; isWhole: boolean }> {
    mustBeTs(threadTs);
    return this.#p.api.all(
      ...([c, a.id, 'conversations.replies', 'messages'] as const),
      { channel: of.id, ts: threadTs, oldest: after },
      q,
    );
  }
  /** One message, or null when it is not there. */
  async message(c: Credentials, a: Account, of: Conversation, ts: string): Promise<Read | null> {
    const raw = await this.#one(c, a, of, ts);
    return raw === null ? null : ((await this.read(c, a, of, [raw]))[0] ?? null);
  }
  /** One message with its secrets, for the vault alone (L84b). Null when it is not there. */
  async unmasked(c: Credentials, a: Account, of: Conversation, ts: string): Promise<SentWords | null> {
    const raw = await this.#one(c, a, of, ts);
    if (raw === null) return null;
    const names = await this.people(c, a, [textIn(raw, 'user')].filter(Boolean));
    const { text } = readable(rawText(raw), { user: () => undefined, channel: () => undefined });
    return { text, sender: this.#messageOf(a, of, raw, names).authorName };
  }
  async #one(c: Credentials, a: Account, of: Conversation, ts: string): Promise<RawMessage | null> {
    mustBeTs(ts);
    try {
      // The first one that is not older than itself: in the conversation, or else among the replies of a thread.
      const query = { channel: of.id, ts, oldest: ts, latest: ts, inclusive: 'true', limit: 5 };
      const page = await this.#p.api.read(c, a.id, 'conversations.replies', query);
      const { items, isWhole } = pageIn(page, 'messages');
      if (!isWhole || items.some((m) => !isTs(textIn(m, 'ts')))) throw new MessageUncertain();
      const raw = items.filter((m) => textIn(m, 'ts') === ts && isSaid(m));
      // A match stands on its own. Absence counts only when Slack has finished the list.
      const more = page['has_more'];
      if (raw.length === 0 && (cursorIn(page) !== '' || (more !== undefined && more !== false)))
        throw new MessageUncertain();
      return raw[0] ?? null;
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found') return null;
      throw e;
    }
  }
  /** What stands there, with names for ids and without secrets, oldest first. */
  async read(
    c: Credentials,
    a: Account,
    of: Conversation,
    raw: readonly RawMessage[],
    o: ReadOptions = {},
  ): Promise<Read[]> {
    const said = raw.filter((m) => isTs(textIn(m, 'ts')));
    const ids = said.flatMap((m) => [textIn(m, 'user'), ...idsIn(rawText(m))]).filter((x) => x !== '');
    const names = await this.people(c, a, ids, o);
    return said.map((m) => this.#messageOf(a, of, m, names)).sort((x, y) => compareTs(x.ts, y.ts));
  }
  /** Who these are. Whoever Slack says nothing of keeps the id as a name. */
  async people(
    c: Credentials,
    a: Account,
    ids: readonly string[],
    o: { fresh?: boolean } & ReadOptions = {},
  ): Promise<Map<string, Person>> {
    const now = this.#p.clock.now();
    const key = (id: string): string => `${a.id}/${a.binding}/${id}`;
    const lasts = o.fresh === true ? KIND_LASTS_MS : NAME_LASTS_MS;
    const known = new Map<string, Person>();
    const asked: string[] = [];
    for (const id of new Set(ids)) {
      const kept = this.#people.get(key(id));
      if (kept !== undefined && kept.at > now - lasts) known.set(id, kept.person);
      else asked.push(id);
    }
    const own = configOf(a).workspaceId ?? '';
    // Membership is always read live. Only the short-lived profiles of those members are reused.
    if (o.fresh && asked.length > MOST_ONE_BY_ONE)
      for (const person of await this.#everybody(c, a, new Set(asked))) known.set(person.id, person);
    let busy = false;
    await eachOf(
      asked.filter((id) => !known.has(id)),
      AT_ONCE,
      async (id) => {
        if (busy) return;
        try {
          const said = await this.#p.api.read(
            c,
            a.id,
            'users.info',
            { user: id },
            o.fresh ? o : { mostWaitMs: 0 },
          );
          const person = personIn(objectIn(said, 'user') ?? {}, own);
          if (person.id === id) {
            known.set(id, person);
            this.keep(a, person);
          }
        } catch (e) {
          if (c.signal?.aborted) throw e;
          if (e instanceof XinuError && e.code === 'not_found') return;
          if (!o.fresh && (e instanceof SlackBusy || e instanceof SlackRefused || reasonOf(e) !== null)) {
            busy = true;
            return;
          }
          throw e;
        }
      },
    );
    return known;
  }
  keep(a: Account, person: Person): void {
    if (this.#people.size >= MOST_NAMES) {
      const first = this.#people.keys().next().value;
      if (first !== undefined) this.#people.delete(first);
    }
    this.#people.set(`${a.id}/${a.binding}/${person.id}`, { person, at: this.#p.clock.now() });
  }
  /** Direct messages have no name of their own: they are called like the other person. */
  async named(c: Credentials, a: Account, all: readonly Conversation[]): Promise<Conversation[]> {
    const people = await this.people(
      c,
      a,
      all.flatMap((x) => x.user ?? []),
    );
    return all.map((x) => {
      const other = x.user === null ? undefined : people.get(x.user);
      const name = other?.name ?? x.name;
      return {
        ...x,
        name: this.#p.mask(name === '' ? x.id : name).text,
        external: x.external || other?.isOutsider === true,
        teams: other?.isOutsider === true && other.team !== '' ? [...x.teams, other.team] : x.teams,
      };
    });
  }
  channel(a: Account, of: Conversation): SlackChannel {
    return this.#channelOf(a, of);
  }
  /** Where the owner opens a message. */
  linkOf(a: Account, channelId: string, ts: string, threadTs: string | null): string {
    const { url = '' } = configOf(a);
    if (url === '') return '';
    const at = `${url}/archives/${channelId}/p${ts.replace('.', '')}`;
    return threadTs === null || threadTs === ts ? at : `${at}?thread_ts=${threadTs}&cid=${channelId}`;
  }

  #accessOf(a: Account, id: string): SlackChannel['access'] {
    // As the row is now, and not as it was when the work began.
    return this.#p.store().readTx((r) => accessOf(r, findRow(r, a.id) ?? a, id));
  }
  #endLeft(a: Account, isThere: (id: string) => boolean): void {
    const { store, clock } = this.#p;
    store().tx((t) => endLeft(t, clock, a, isThere));
  }
  #channelOf(a: Account, x: Conversation): SlackChannel {
    return {
      ...{ id: x.id, name: x.name, kind: x.kind, memberCount: x.memberCount, external: x.external },
      access: this.#accessOf(a, x.id),
    };
  }
  #messageOf(a: Account, of: Conversation, m: RawMessage, people: ReadonlyMap<string, Person>): Read {
    const { mask } = this.#p;
    const owner = configOf(a).ownerUserId ?? '';
    const raw = rawText(m);
    const [ts, thread, user] = [textIn(m, 'ts'), textIn(m, 'thread_ts'), textIn(m, 'user')];
    const { text, mentions } = readable(raw, {
      user: (id) => people.get(id)?.name,
      channel: () => undefined,
    });
    const threadTs = isTs(thread) && thread !== ts ? thread : null;
    const author =
      people.get(user)?.name ??
      (textIn(m, 'username') || textIn(objectIn(m, 'bot_profile'), 'name') || user || textIn(m, 'bot_id'));
    const latest = textIn(m, 'latest_reply');
    return {
      ref: { channel: 'slack', account: a.id, conversation: of.id, threadTs: threadTs ?? ts, ts },
      ...{ channelId: of.id, ts, threadTs, authorId: user || textIn(m, 'bot_id') },
      ...{ authorName: mask(author).text, text: mask(text).text, at: atOf(ts) },
      replyCount: Number(m['reply_count'] ?? 0) || 0,
      edited: isObject(m['edited']),
      mentionsOwner: owner !== '' && mentions.includes(owner),
      permalink: this.linkOf(a, of.id, ts, threadTs),
      files: listIn(m, 'files').map((f) => ({
        name: mask(textIn(f, 'name') || textIn(f, 'title') || 'a file').text,
        mediaType: textIn(f, 'mimetype') || 'application/octet-stream',
        size: Number(f['size'] ?? 0) || 0,
      })),
      ...{ isOwn: owner !== '' && user === owner, callsMany: callsMany(raw) },
      latestReply: isTs(latest) ? latest : null,
    };
  }
}

/** Without what only code reads. */
export function shownOf(m: Read): SlackMessage {
  const { ref, channelId, ts, threadTs, authorId, authorName, text, at, replyCount, edited } = m;
  return {
    ...{ ref, channelId, ts, threadTs, authorId, authorName, text, at, replyCount, edited },
    ...{ mentionsOwner: m.mentionsOwner, permalink: m.permalink, files: m.files },
  };
}
export const isSaid = (m: RawMessage): boolean => SAID.has(textIn(m, 'subtype'));
export const saidIn = (page: JsonObject): RawMessage[] => listIn(page, 'messages').filter(isSaid);

/** A program often puts all that it says beside an empty text. */
function rawText(m: RawMessage): string {
  const text = textIn(m, 'text');
  if (text !== '') return text;
  return listIn(m, 'attachments')
    .map((x) => textIn(x, 'text') || textIn(x, 'fallback') || textIn(x, 'title'))
    .filter(Boolean)
    .join('\n');
}
/** A hit of the search says only in its address in which thread it stands. */
function withThread(m: RawMessage): RawMessage {
  const thread = URL.parse(textIn(m, 'permalink'))?.searchParams.get('thread_ts') ?? '';
  return isTs(thread) ? { ...m, thread_ts: thread } : m;
}

/** `isListed`: from the list of what the owner is in, which says so by naming it. */
function conversationIn(x: JsonObject, own: string, isListed: boolean): Conversation | null {
  const id = textIn(x, 'id');
  if (!isConversation(id)) return null;
  const is = (k: string): boolean => x[k] === true;
  const kind: Conversation['kind'] = is('is_im')
    ? 'dm'
    : is('is_mpim')
      ? 'group_dm'
      : is('is_private') || is('is_group')
        ? 'private'
        : 'public';
  // Direct messages and the owner's own list can establish membership without a flag.
  const archived = x['is_archived'];
  if (archived !== undefined && typeof archived !== 'boolean') return null;
  const member = x['is_member'];
  const implicit = isListed || kind.endsWith('dm');
  if (member !== undefined && typeof member !== 'boolean') return null;
  if (member === undefined && !implicit && !archived) return null;
  const teams = ['connected_team_ids', 'shared_team_ids'].flatMap((k) => {
    const v = x[k];
    return Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string' && t !== own) : [];
  });
  const count = x['num_members'];
  return {
    ...{
      id,
      kind,
      name: kind === 'group_dm' ? groupName(textIn(x, 'name')) : textIn(x, 'name'),
    },
    user: kind === 'dm' ? textIn(x, 'user') || null : null,
    isMember: member ?? implicit,
    isArchived: archived ?? false,
    external: is('is_ext_shared') || (is('is_shared') && !is('is_org_shared')),
    memberCount: typeof count === 'number' ? count : null,
    teams: [...new Set(teams)].sort(),
  };
}
/** `mpdm-dana--kim--sam-1` */
const groupName = (s: string): string =>
  s
    .replace(/^mpdm-/, '')
    .replace(/-\d+$/, '')
    .split('--')
    .join(', ');

export function personIn(u: JsonObject, own: string): Person {
  const is = (k: string): boolean => u[k] === true;
  const profile = objectIn(u, 'profile');
  const [id, team] = [textIn(u, 'id'), textIn(u, 'team_id')];
  const name =
    textIn(profile, 'display_name') ||
    textIn(profile, 'real_name') ||
    textIn(u, 'real_name') ||
    textIn(u, 'name');
  return {
    ...{ id, name: (name || id).replaceAll(/\s+/g, ' ').trim(), team },
    isGuest: is('is_restricted') || is('is_ultra_restricted'),
    // Who does not say whose they are is nobody of ours.
    isOutsider: is('is_stranger') || (team !== own && !is('is_bot')),
  };
}
