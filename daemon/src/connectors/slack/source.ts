import type { Json, JsonObject, Labels } from '@xinu/proto';
import { findRow, mustBeSignIn, rootOf, signInOf } from '../../connections/rows.ts';
import type { Account, Credentials } from '../../connections/types.ts';
import { noticeThread, putNotice } from '../../engine/health.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Trigger } from '../../scheduler/automation.ts';
import type { StillTrue } from '../../scheduler/registries.ts';
import { findAutomation } from '../../scheduler/rows.ts';
import type { FoundFiring, Look, TriggerSource, Watch } from '../../scheduler/triggers/port.ts';
import { retireQueued } from '../../scheduler/triggers/rows.ts';
import type { Store } from '../../store/index.ts';
import { isKnown, sourceRef } from '../shared/handles.ts';
import {
  type MessageFacts,
  type MessageFilter,
  type NewItem,
  eventOf,
  filterOf,
  matches,
} from '../shared/message-source.ts';
import { accessOf, configOf, startsWork } from './access.ts';
import { SlackBusy, SlackRefused } from './api.ts';
import { timesOf } from './coverage.ts';
import { MessageUncertain, type SlackConnector, isSlack, reasonIn } from './index.ts';
import { type ReplyPlace, olderReplies, watchNews } from './reading.ts';
import {
  type Conversation,
  type Range,
  type Read,
  atOf,
  compareTs,
  isConversation,
  isTs,
  newestOf,
  tsAt,
} from './types.ts';

// A new Slack message as something that starts work (rules 5 to 8). Without a socket it is looked for once a minute, direct
// messages first. The place of a conversation moves only when its messages and the replies in its threads were read.

/** So many conversations in one look: Slack answers fifty such questions in a minute, and others want to ask as well. */
const MOST_LOOKED = 40;
/** Of the starts of threads, in pages of 200 messages. A digest looks further back. */
const BACK = 1;
const PAGES = 5;
/** Of the starts that lie further back, in one look and of all conversations together. */
const OLDER_PAGES = 5;

type ByMessage = Trigger & { kind: 'message' };
/** It goes back and forth as JSON, and holds ids and times alone. */
interface Armed {
  armed: number;
  /** New messages may start no work here, so nobody waits for a look. */
  isOff?: true;
}
interface State extends Armed {
  /** Under which signature and which sign-in. What came under another one is no news. */
  activation: string;
  binding: number;
  /** From here on a message is news. */
  began: string;
  /** Up to where each conversation was read. */
  places: Record<string, string>;
  /** When each was read last, whether or not anything new stood there. A state from before this was kept has none. */
  looked?: Record<string, number>;
  /** Which conversation is the first of the next look. */
  turn: number;
  incomplete?: boolean;
  refused?: string[];
  /** Bursts are read from newest to oldest in bounded slices. Never move the live place backwards. */
  pending?: Record<string, Range[]>;
  /** Conversations with more starts of threads than one look reads. Those further back are gone through over several looks. */
  older?: Record<string, ReplyPlace>;
}
interface Under {
  a: Account;
  binding: number;
  signIn: string;
  activation: { id: string; at: number };
}
export interface SlackSourceParts {
  clock: Clock;
  store: () => Store;
  slack: SlackConnector;
}

const keyOf = (account: string, channel: string, ts: string): string => `slack:${account}:${channel}:${ts}`;
function namedIn(key: string): { account: string; channel: string; ts: string } | null {
  const [kind, account = '', channel = '', ts = '', ...more] = key.split(':');
  return kind === 'slack' && more.length === 0 && isConversation(channel) && isTs(ts)
    ? { account, channel, ts }
    : null;
}
const armedOf = (armed: number): JsonObject => ({ armed });
const unreachable = (): XinuError =>
  new XinuError('tool_failed', 'Slack cannot be reached now', { reason: 'offline' });
/** No failure of the source: it is asked again a little later. */
const orUnreachable = (e: unknown): unknown =>
  e instanceof SlackBusy ||
  reasonIn(e) === 'server_unreachable' ||
  (e instanceof XinuError && ['superseded', 'paused'].includes(e.code))
    ? unreachable()
    : e;

export class SlackSource implements TriggerSource<ByMessage> {
  readonly #p: SlackSourceParts;

  constructor(p: SlackSourceParts) {
    this.#p = p;
  }

  everyMinutes(): number {
    return 1;
  }
  begin(): Json {
    return armedOf(this.#p.clock.now());
  }
  nextAt(_: Watch<ByMessage>, state: Json): number | null {
    const known = state as unknown as Armed | State | null;
    return known === null || 'places' in known || known.isOff === true ? null : 0;
  }
  check(r: Reader, { trigger, space }: Watch<ByMessage>): void {
    const a = findRow(r, trigger.account);
    if (a === null || !isSlack(a) || a.space !== space)
      throw new XinuError('invalid_argument', 'this space has no such Slack account', {
        field: 'trigger.account',
      });
    filterOf(trigger.filter, 'trigger.filter');
  }
  mustBeAllowed(r: Reader, { trigger }: Watch<ByMessage>): void {
    if (startsWork(r, trigger.account) === null)
      throw new XinuError(
        'policy_blocked',
        'new Slack messages start no work until you switch that on for this account',
        { field: 'trigger.account' },
      );
  }
  waits(r: Reader, { trigger }: Watch<ByMessage>): string | null {
    return findRow(r, trigger.account) === null || startsWork(r, trigger.account) !== null
      ? null
      : 'Waits: new messages may not start work in this account';
  }

  async poll(w: Watch<ByMessage>, given: Json | null, signal: AbortSignal): Promise<Look> {
    const known = given as unknown as Armed | State | null;
    const armed = known?.armed ?? this.#p.clock.now();
    const under = this.#p.store().readTx((r) => this.#underNow(r, w));
    // While it is off nothing is asked, and what comes meanwhile is no news once it is on again.
    if (under === null) return { firings: [], state: { ...armedOf(armed), isOff: true } };
    try {
      return await this.#look(w, under, placesIn(known, under, armed, this.#p.clock.now()), signal);
    } catch (e) {
      throw orUnreachable(e);
    }
  }
  /** Null: new messages start no work. Throws while the account cannot be read. */
  #underNow(r: Reader, { trigger }: Watch<ByMessage>): Under | null {
    const activation = startsWork(r, trigger.account);
    const a = findRow(r, trigger.account);
    if (activation === null || a === null) return null;
    if (a.state !== 'ok' || a.paused) throw unreachable();
    return { a, binding: rootOf(r, a).binding, signIn: signInOf(r, a), activation };
  }

  async #look(
    w: Watch<ByMessage>,
    { a, signIn, activation }: Under,
    known: State,
    signal: AbortSignal,
  ): Promise<Look> {
    const { slack, clock, store } = this.#p;
    const filter = filterOf(w.trigger.filter, 'trigger.filter');
    const places = { ...known.places };
    let looked = known.looked;
    const pending = new Map(Object.entries(known.pending ?? {}));
    const older = new Map(Object.entries(known.older ?? {}));
    const found: { of: Conversation; m: Read }[] = [];
    const refused = new Set<string>();
    const names = new Map<string, string>();
    const missed: { name: string; range: Range }[] = [];
    let { turn } = known;
    let incomplete = false;
    await slack.at(
      a,
      async (c) => {
        const wanted = await this.#wanted(c, a, filter);
        // A refusal preserves even the absence of a position. It is neither a first look nor a rejoin.
        if (wanted.refused !== undefined) {
          refused.add(wanted.refused);
          return;
        }
        looked = {};
        const { all } = wanted;
        incomplete = wanted.incomplete;
        // Of one that has come since then nothing was missed before now.
        const since = known.looked === undefined ? atOf(known.began) : clock.now();
        if (!incomplete)
          for (const id of Object.keys(places))
            if (!wanted.joined.has(id)) {
              delete places[id];
              pending.delete(id);
              older.delete(id);
            }
        for (const of of all) {
          const { id } = of;
          names.set(id, of.name);
          if (known.refused?.includes(id)) refused.add(id);
          looked[id] = known.looked?.[id] ?? since;
          const opened = configOf(a).reopened?.[id];
          const start =
            known.looked === undefined || of.kind === 'dm' || opened !== undefined
              ? known.began
              : tsAt(since);
          const last = places[id] ?? start;
          places[id] = opened === undefined ? last : newestOf(last, tsAt(opened));
          if (opened !== undefined && atOf(older.get(id)?.since ?? places[id]) < opened) older.delete(id);
          if (opened !== undefined && atOf(pending.get(id)?.[0]?.afterTs ?? places[id]) < opened)
            pending.delete(id);
        }
        // Give one waiting round first use of the shared reply allowance. The rest of
        // the same five-page budget follows the live posts, including any new rounds.
        const resume = (pages: number) => this.#goBack(c, a, all, older, found, refused, pages);
        const used = await resume(1);
        const start = all.length === 0 ? 0 : turn % all.length;
        const some = [...all.slice(start), ...all.slice(0, start)].slice(0, MOST_LOOKED);
        for (const of of some) {
          const [gap, ...rest] = pending.get(of.id) ?? [];
          const window = gap ?? { afterTs: places[of.id] ?? known.began, untilTs: null };
          const { afterTs } = window;
          const at = clock.now();
          try {
            const news = await watchNews(slack, c, a, of, {
              window,
              replies: older.get(of.id),
              now: at,
              pages: PAGES,
              back: BACK,
            });
            refused.delete(of.id);
            for (const m of news.messages) if (!m.isOwn) found.push({ of, m });
            if (compareTs(news.from, afterTs) > 0) {
              const range = { afterTs, untilTs: news.from };
              pending.set(of.id, [range, ...rest]);
              if (gap === undefined) missed.push({ name: of.name, range });
            } else if (rest.length > 0) pending.set(of.id, rest);
            else pending.delete(of.id);
            if (news.replies !== undefined) {
              places[of.id] = news.place;
              if (news.replies.since === news.place && !news.replies.round && !news.replies.ahead)
                older.delete(of.id);
              else {
                if (news.replies.round && !older.get(of.id)?.round) older.delete(of.id);
                older.set(of.id, news.replies);
              }
            }
          } catch (e) {
            const isShut = e instanceof XinuError && ['not_found', 'policy_blocked'].includes(e.code);
            // What was read so far counts, and the next look begins with this one.
            if (e instanceof SlackBusy && (turn !== known.turn || used > 0)) break;
            if (!isShut) throw e;
            refused.add(of.id);
            turn += 1;
            continue;
          }
          looked[of.id] = at;
          turn += 1;
        }
        if (all.length <= MOST_LOOKED && turn - known.turn === all.length) turn = 0;
        await resume(OLDER_PAGES - used);
      },
      { signal, signIn },
    );
    const firings = store().readTx((r) => {
      mustBeSignIn(r, a, signIn);
      // It was switched off while Slack was asked, and maybe on again.
      if (startsWork(r, a.id)?.id !== activation.id) return null;
      const live = findRow(r, a.id);
      if (live === null) return null;
      const unique = new Map(found.map((f) => [keyOf(a.id, f.of.id, f.m.ts), f]));
      return [...unique.values()]
        .filter(
          ({ of, m }) =>
            accessOf(r, live, of.id) !== 'none' && m.at >= (configOf(live).reopened?.[of.id] ?? 0),
        )
        .toSorted((x, y) => compareTs(x.m.ts, y.m.ts))
        .map(({ of, m }) => ({ of, m, item: this.#itemOf(r, a, of, m) }))
        .filter(({ of, item }) => matches(inFilter(filter, of), item.facts, false))
        .map(({ m, item }) => firingOf(a, m, item));
    });
    if (firings === null) return { firings: [], state: armedOf(known.armed) };
    if (missed.length > 0) this.#tellMissed(a, missed);
    const newly = [...refused].filter((id) => !known.refused?.includes(id));
    if (newly.length > 0)
      this.#tell(
        a,
        `Slack could not read ${newly.map((id) => names.get(id) ?? id).join(', ')}. Other conversations are still checked.`,
      );
    return {
      firings,
      state: {
        ...known,
        places,
        ...(looked === undefined ? {} : { looked }),
        turn,
        incomplete,
        refused: [...refused],
        pending: Object.fromEntries(pending),
        older: Object.fromEntries(older),
      },
    };
  }
  /** A round goes to the back after each page, even if it needed the entire reply allowance. */
  async #goBack(
    c: Credentials,
    a: Account,
    all: readonly Conversation[],
    older: Map<string, ReplyPlace>,
    found: { of: Conversation; m: Read }[],
    refused: Set<string>,
    pages: number,
  ): Promise<number> {
    const there = new Map(all.map((of) => [of.id, of]));
    for (let n = 0; n < pages; n += 1) {
      const [first] = [...older].flatMap(([id, x]) => {
        const of = there.get(id);
        return of === undefined || refused.has(id) || x.round === undefined
          ? []
          : [{ of, known: { ...x, round: x.round } }];
      });
      if (first === undefined) return n;
      const { of, known } = first;
      try {
        const got = await olderReplies(this.#p.slack, c, a, of, known, this.#p.clock.now());
        for (const m of got.replies) if (!m.isOwn) found.push({ of, m });
        older.delete(of.id);
        older.set(of.id, got.place);
      } catch (e) {
        // The place stays, and the next look goes on from there.
        if (e instanceof SlackBusy) return n + 1;
        if (!(e instanceof XinuError && ['not_found', 'policy_blocked'].includes(e.code))) throw e;
        refused.add(of.id);
      }
    }
    return pages;
  }
  /** Direct messages first. With a conversation named in the filter that one alone is asked for. */
  async #wanted(
    c: Credentials,
    a: Account,
    filter: MessageFilter,
  ): Promise<{ all: Conversation[]; incomplete: boolean; joined: Set<string>; refused?: string }> {
    const { slack, store } = this.#p;
    const channels = filter.filter((e) => e.field === 'channel');
    const id = channels.find((e) => e.op === 'equals' && isConversation(e.value.trim()))?.value.trim();
    const refused = new Set<string>();
    const { all, isWhole } =
      id === undefined
        ? await slack.joined(c, a)
        : { all: await slack.byId(c, a, [id], refused), isWhole: true };
    const named = await slack.named(c, a, all);
    const wanted = store().readTx((r) => {
      const now = findRow(r, a.id) ?? a;
      return named
        .filter((of) => accessOf(r, now, of.id) !== 'none' && channels.every((e) => isNamed(e, of)))
        .toSorted((x, y) => Number(y.kind.endsWith('dm')) - Number(x.kind.endsWith('dm')));
    });
    return {
      all: wanted,
      incomplete: !isWhole,
      joined: new Set(all.map((of) => of.id)),
      ...(id !== undefined && refused.has(id) ? { refused: id } : {}),
    };
  }
  #itemOf(r: Reader, a: Account, of: Conversation, m: Read): NewItem {
    const facts: MessageFacts = {
      // Slack itself says who wrote it, and nobody can write another name there.
      from: { kind: 'slack_user', value: m.authorId, accountId: a.id },
      ...{ to: [], subject: '', text: m.text, labels: [], hasAttachment: m.files.length > 0 },
      channel: { kind: 'slack_conversation', value: of.id, accountId: a.id },
      knownSender: isKnown(r, a.space, m.authorId),
      ...{ direct: of.kind === 'dm', mentionsOwner: m.mentionsOwner, authenticated: true },
    };
    return {
      ...{ accountId: a.id, itemId: m.ts, dedupeKey: keyOf(a.id, of.id, m.ts), at: m.at },
      ...{ conversation: of.id, facts },
    };
  }

  /** What was found before the owner switched it off, or closed the conversation, starts nothing. */
  recheck(r: Reader, w: Watch<ByMessage>, keys: readonly string[], when: 'start' | 'delivery'): StillTrue {
    if (when === 'delivery') return { keys: [...keys] };
    const { account } = w.trigger;
    const [a, activation] = [findRow(r, account), startsWork(r, account)];
    if (a === null || activation === null) return { keys: [] };
    return {
      keys: keys.filter((k) => {
        const n = namedIn(k);
        return (
          n?.account === account &&
          atOf(n.ts) >= Math.max(activation.at, configOf(a).reopened?.[n.channel] ?? 0) &&
          accessOf(r, a, n.channel) !== 'none'
        );
      }),
    };
  }
  /** Right before the work: whoever has deleted a message wants nothing done about it. */
  async confirm(
    w: Watch<ByMessage>,
    keys: readonly string[],
    signal: AbortSignal,
    onGone?: (key: string) => void,
  ): Promise<StillTrue> {
    const { slack, store } = this.#p;
    const { under, version } = store().readTx((r) => ({
      under: this.#underNow(r, w),
      version: findAutomation(r, w)?.version,
    }));
    if (under === null) return { keys: [] };
    const { a, signIn, activation } = under;
    // Keep departures across a credential retry too. One departure settles every queued key of that room.
    const gone = new Set<string>();
    return slack.at(
      a,
      async (c) => {
        const beforeEnd = (r: Reader): void => {
          signal.throwIfAborted();
          c.signal?.throwIfAborted();
          const live = this.#underNow(r, w);
          const automation = findAutomation(r, w);
          if (
            live?.signIn !== signIn ||
            live.activation.id !== activation.id ||
            live.a.generation !== a.generation ||
            live.a.space !== w.space ||
            automation?.version !== version ||
            (automation !== null && (!automation.enabled || automation.holds.length > 0))
          )
            throw new XinuError('superseded', 'The Slack check is no longer current');
        };
        const onLeft = (ids: readonly string[]): void => {
          const left = (key: string): boolean => {
            const n = namedIn(key);
            return n?.account === a.id && ids.includes(n.channel);
          };
          store().tx((t) => {
            beforeEnd(t);
            retireQueued(t, 'message:slack', a.id, left, this.#p.clock.now());
          });
          for (const key of keys) {
            if (!left(key)) continue;
            gone.add(key);
            onGone?.(key);
          }
        };
        const check = { beforeEnd, onLeft };
        const here: string[] = [];
        const later: string[] = [];
        for (const key of keys) {
          const n = namedIn(key);
          if (n === null || n.account !== a.id || gone.has(key)) continue;
          try {
            slack.mustBeOn(a, n.channel);
            const refused = new Set<string>();
            const [of] = await slack.byId(c, a, [n.channel], refused, check);
            if (of === undefined) {
              if (refused.has(n.channel)) later.push(key);
              continue;
            }
            if ((await slack.message(c, a, of, n.ts, check)) !== null) here.push(key);
          } catch (e) {
            if (
              e instanceof MessageUncertain ||
              (e instanceof SlackRefused && ['channel_is_limited_access', 'access_denied'].includes(e.error))
            ) {
              later.push(key);
              continue;
            }
            if (!(e instanceof XinuError && ['not_found', 'policy_blocked'].includes(e.code))) throw e;
          }
        }
        const live = here.filter((key) => !gone.has(key));
        const waiting = later.filter((key) => !gone.has(key));
        return waiting.length === 0 ? { keys: live } : { keys: live, later: waiting };
      },
      { signal, signIn },
    );
  }

  #tellMissed(a: Account, missed: readonly { name: string; range: Range }[]): void {
    const timeText = (at: number): string =>
      `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
    const lines = missed.map(({ name, range }) => {
      const { from, to } = timesOf(range);
      return `“${name}” from ${timeText(from)} to ${timeText(to)}`;
    });
    this.#tell(
      a,
      `More was written in Slack than could be looked at in one check. Reading will continue for ${lines.join(', ')}. Work may start late.`,
    );
  }
  #tell(a: Account, text: string): void {
    this.#p.store().tx((t) => {
      const threadId = noticeThread(t, [a.space]);
      if (threadId === null || findRow(t, a.id) === null) return;
      putNotice(t, {
        ...{ code: 'slack_gap', threadId },
        text,
        labels: { spaces: [a.space], private: true, untrusted: true, privateSources: [a.id] },
      });
    });
  }
}

/** When the conversation was read that was read longest ago, by the text of a state. Null: nobody can say, or there is none. */
export function oldestLook(state: string): number | null {
  const { looked = {} } = JSON.parse(state) as Partial<State>;
  const all = Object.values(looked);
  return all.length === 0 ? null : all.reduce((a, b) => Math.min(a, b));
}

/** Where a watch goes on. Under another signature or another sign-in it begins, and what lies there is no news. */
function placesIn(known: Armed | State | null, u: Under, armed: number, now: number): State {
  const place = known !== null && 'places' in known && known.activation === u.activation.id ? known : null;
  if (place?.binding === u.binding) return place;
  const began = tsAt(place === null ? Math.max(armed, u.activation.at) : now);
  return { armed, activation: u.activation.id, binding: u.binding, began, places: {}, turn: 0 };
}
const plain = (s: string): string => s.trim().replace(/^#/, '').toLowerCase();
/** The owner writes the name of a channel, and Slack knows it by its id. */
const isNamed = ({ op, value }: MessageFilter[number], of: Conversation): boolean =>
  value.trim() === of.id ||
  (op === 'equals' ? plain(of.name) === plain(value) : plain(of.name).includes(plain(value)));
const inFilter = (filter: MessageFilter, of: Conversation): MessageFilter =>
  filter.map((e) =>
    e.field === 'channel' && isNamed(e, of) ? { field: 'channel', op: 'equals', value: of.id } : e,
  );

function firingOf(a: Account, m: Read, item: NewItem): FoundFiring {
  const labels: Labels = {
    ...{ spaces: [a.space], private: true, untrusted: true },
    privateSources: [sourceRef(a.id, m.channelId)],
  };
  const event = { ...eventOf('slack', item), ref: { ...m.ref } };
  return { key: item.dedupeKey, event: event as unknown as JsonObject, labels };
}
