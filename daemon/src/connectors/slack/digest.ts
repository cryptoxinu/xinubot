import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { DigestCard, DigestItem, Json, JsonObject, Labels } from '@xinu/proto';
import { signInOf } from '../../connections/rows.ts';
import type { Account, Credentials } from '../../connections/types.ts';
import { cancelledBy } from '../../engine/fence.ts';
import { type Reader, isActive, readRun } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import { stateAccount } from '../../scheduler/occurrences.ts';
import type { GateInput, GateOutput } from '../../scheduler/registries.ts';
import { findAutomation } from '../../scheduler/rows.ts';
import { dropForRun, forRunOf, pendingOf } from '../../scheduler/runs.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { DigestGap } from '../../tools/cards/digest.ts';
import { sourceRef } from '../shared/handles.ts';
import { type Limits, limitsNow } from '../shared/limits.ts';
import { type DigestInput, checkDigest } from '../shared/message-source.ts';
import { accessOf, configOf } from './access.ts';
import { SlackBusy } from './api.ts';
import { FIRST_MS, type Outcome, after, timesOf, untold, windowsOf } from './coverage.ts';
import { type Cut, type Ranked, capped, inOrder, itemsOf, placeOf, threadsOf } from './digest-parts.ts';
import { LIST_LIMIT, MembershipUncertain, type SlackConnector, needsOwner, slackRow } from './index.ts';
import { type News, newsOf } from './reading.ts';
import {
  type Conversation,
  type Coverage,
  type Range,
  type SlackDigest,
  atOf,
  isConversation,
  isTs,
  newestOf,
  tsAt,
} from './types.ts';

// What happened in Slack since the last digest, found by code (rules 9 to 15). With nothing new no model is asked. Between
// two digests only ids and times are kept, and no word that anybody has written. Its run has the words for as long as it goes
// on, so that they are not read again when the daemon was started anew meanwhile.

export const UNREAD_GATE = 'slack.unread';
/** Of one digest: direct messages first. The others are named as not looked at. */
const MOST_CONVERSATIONS = 400;
/** A small inbox follows the longest-waiting conversation. Larger inboxes share the whole rotation. */
const FIRST_DMS = 40;
const PAGES = 10;
/** A digest may wait for its turn at Slack, as nobody sits in front of it. The gate as a whole has five minutes. */
const MOST_WAIT_MS = 61_000;
const MOST_TIME_MS = 4 * 60_000;
/** So long all questions together may take for a card that is being made, which has a minute. */
const MOST_CARD_MS = 40_000;
const MOST_KEPT = 20;
const MOST_NAMED = 12;

export interface DigestParts {
  clock: Clock;
  store: () => Store;
  slack: SlackConnector;
  log: () => Logger;
}
/** Kept until the run has ended well, and then until the next digest. */
type State = {
  id: string;
  account: string;
  signIn?: string;
  /** The last settled digest, so a late membership check cannot change its successor. */
  previous?: string;
  starts?: Record<string, string>;
  /** When it was made. */
  at: number;
  /** Where a conversation begins of which nothing is noted: a day before the first digest. */
  first: string;
  ranges: Record<string, Coverage>;
  /** What this very digest covers, by conversation, so that it can be read again after a crash. */
  made: Record<string, Range[]>;
  unreadable: string[];
  /** So many conversations were not looked at. */
  skipped: number;
  incomplete?: boolean;
  /** When each was looked at last. Only where one look does not reach all of them: whichever waits longest comes first. */
  lookedAt?: Record<string, number>;
  /** By conversation: replies in threads that began before this were not looked at, and a card still has to say it. */
  olderThreads?: Record<string, { before: string }>;
  /** What was not reached, as the owner was told of it. */
  limits?: Limits;
  /** There was something to tell, so it is kept only once a card has told it. */
  isNews?: boolean;
};
type Membership = Pick<State, 'id' | 'previous' | 'account' | 'signIn' | 'at' | 'first' | 'starts'>;
interface Looked {
  of: Conversation;
  news: News[];
}
interface Made {
  digest: SlackDigest;
  cut: Cut;
  input: DigestInput;
  names: Map<string, string>;
}
/** What the scheduler keeps of it for its run. All else is made of this and the state. */
type ForRun = Pick<State, 'id' | 'account'> & { cut: Cut; names: [string, string][] };

export class SlackUnread {
  readonly #p: DigestParts;
  readonly #kept = new Map<string, { account: string; made: Made }>();

  constructor(p: DigestParts) {
    this.#p = p;
  }

  forget = (t: Tx, account: string): void => {
    for (const [id, item] of this.#kept) if (item.account === account) this.#kept.delete(id);
    t.prepare(
      `DELETE FROM cursors WHERE account_id GLOB 'aut:*' AND (stream = 'state' OR stream GLOB 'pending:*'
         OR stream GLOB 'for_run:*')
       AND CASE WHEN json_valid(position) THEN json_extract(position, '$.account') = ?
         AND json_extract(position, '$.id') GLOB 'dig_*' ELSE 0 END`,
    ).run([account]);
  };

  // -- The check before the run

  gate = async (i: GateInput, params: JsonObject): Promise<GateOutput> => {
    const channels = channelsIn(params);
    const { a, space } = this.#p.store().readTx((r) => {
      const own = findAutomation(r, { bot: i.bot, slug: i.automation })?.space ?? '';
      return { a: this.#accountFor(r, own, params['account']), space: own };
    });
    const signIn = this.#p.store().readTx((r) => signInOf(r, a));
    const saved = stateIn(i.state, a.id);
    const before = saved?.signIn === undefined || sameBinding(saved.signIn, signIn) ? saved : null;
    const id = `dig_${randomUUID()}`;
    const names = new Map<string, string>();
    let starts: Record<string, string> = {};
    const first = before?.first ?? tsAt(i.now - FIRST_MS);
    const membership = {
      ...{ id, account: a.id, signIn, at: i.now, first },
      ...(before === null ? {} : { previous: before.id }),
    };
    // Keep the other rooms' initial day even if the first check stops between two lookups.
    // A credential retry of this same check must also remember every departure so far.
    const kept = { ...before?.starts };
    if (before?.starts === undefined) {
      for (const id of Object.keys(before?.ranges ?? {})) kept[id] = first;
      for (const id of channels ?? []) kept[id] = first;
    }
    const departed = new Set<string>();
    const onLeft = (left: readonly string[]): void => {
      for (const id of left) {
        departed.add(id);
        delete kept[id];
      }
      this.#saveGate(i, { ...membership, starts: kept });
    };
    const looked: Looked[] = [];
    let ranges: Record<string, Coverage> = {};
    let made: State['made'] = {};
    const unreadable: string[] = [];
    let lookedAt: Record<string, number> = {};
    let olderThreads: NonNullable<State['olderThreads']> = {};
    let skipped = 0;
    let incomplete = false;
    await this.#p.slack.at(a, async (c) => {
      looked.length = 0;
      unreadable.length = 0;
      const until = this.#p.clock.elapsed() + MOST_TIME_MS;
      const { all, isWhole } = await this.#p.slack.joined(c, a, { mostWaitMs: MOST_WAIT_MS });
      incomplete = !isWhole && channels === null;
      const refused = new Set<string>();
      const joined = new Set(all.map((x) => x.id));
      if (isWhole) {
        const left = Object.keys(kept).filter((id) => !joined.has(id));
        if (left.length > 0) onLeft(left);
      } else if (channels !== null) {
        const missing = channels.filter((id) => !joined.has(id));
        for (const id of missing) {
          const [found] = await this.#p.slack.byId(c, a, [id], refused);
          if (found !== undefined) all.push(found);
          else if (!refused.has(id)) onLeft([id]);
        }
      }
      // A room can have a place in the rotation even without a recorded opening.
      const stays = ([id]: [string, unknown]): boolean => !departed.has(id) && (!isWhole || joined.has(id));
      made = {};
      ranges = Object.fromEntries(Object.entries(before?.ranges ?? {}).filter(stays));
      // What no card has said yet is said by the next one.
      olderThreads = Object.fromEntries(
        Object.entries(before?.isNews ? {} : (before?.olderThreads ?? {}))
          .filter(stays)
          .map(([id, item]) => [id, { before: item.before }]),
      );
      starts = before?.starts === undefined ? {} : { ...kept };
      // A refusal preserves the initial day's work, but cannot reopen a former room.
      if (before?.starts === undefined) for (const id of refused) if (!departed.has(id)) starts[id] = first;
      lookedAt = Object.fromEntries(Object.entries(before?.lookedAt ?? {}).filter(stays));
      const readable = this.#readable(a, all, channels, lookedAt);
      // Remember the baseline even for quiet or deferred channels. A newly discovered DM
      // starts with its first message. Channels can have history predating membership.
      for (const of of readable) {
        const id = of.id;
        const opened = configOf(a).reopened?.[id];
        const initial = before?.starts === undefined && !departed.has(id);
        const baseline = initial || of.kind === 'dm' || opened !== undefined ? first : tsAt(i.now);
        const start = starts[id] ?? baseline;
        const since = opened === undefined ? start : newestOf(start, tsAt(opened));
        if (since !== start) {
          delete ranges[id];
          delete olderThreads[id];
        }
        starts[id] = since;
      }
      // One that was named and that the owner is not in any more, or has closed, is said and not passed over.
      for (const id of channels ?? []) if (!readable.some((x) => x.id === id)) unreadable.push(id);
      const some = readable.slice(0, MOST_CONVERSATIONS);
      skipped = readable.length - some.length;
      let isOver = false;
      for (const of of await this.#p.slack.named(c, a, some)) {
        const known = ranges[of.id];
        names.set(of.id, of.name);
        isOver ||= this.#p.clock.elapsed() > until;
        if (isOver) {
          skipped += 1;
          continue;
        }
        const news: News[] = [];
        const done: Outcome[] = [];
        for (const window of windowsOf(known, starts[of.id] ?? first, i.now))
          try {
            const got = await newsOf(this.#p.slack, c, a, of, {
              ...{ window, now: i.now, pages: PAGES, back: PAGES, mostWaitMs: MOST_WAIT_MS },
            });
            news.push(got);
            done.push(got);
            if (got.threadsFrom !== null) olderThreads[of.id] = { before: got.threadsFrom };
          } catch (e) {
            if (needsOwner(e) || c.signal?.aborted === true) throw e;
            this.#p.log().error('slack.unread', e, { account: a.id });
            if (e instanceof SlackBusy) isOver = true;
            if (!unreadable.includes(of.id)) unreadable.push(of.id);
            const end = window.untilTs ?? tsAt(i.now);
            done.push({
              ...{ window, covered: null },
              gaps: [
                {
                  ...{ afterTs: window.afterTs, untilTs: end },
                  why: e instanceof SlackBusy ? 'limit' : 'no_access',
                },
              ],
            });
          }
        // A slow or busy conversation has had a turn. Skipped ones have not.
        lookedAt[of.id] = i.now;
        const now = after(known, done, i.now);
        if (now.covered.length + now.gaps.length > 0) ranges[of.id] = now;
        const read = news.flatMap((n) => n.covered ?? []);
        if (read.length > 0) made[of.id] = read;
        if (news.some((n) => n.messages.length > 0)) looked.push({ of, news });
      }
    });
    const withGaps = Object.keys(ranges).filter((id) => (ranges[id]?.gaps.length ?? 0) > 0);
    const { limits, isNew } = limitsNow(
      before,
      [
        ...(incomplete ? ['list'] : []),
        ...(skipped === 0 ? [] : ['skipped']),
        ...[...new Set([...unreadable, ...withGaps])].map((id) => `unread:${id}`),
        ...Object.keys(olderThreads).map((id) => `older:${id}`),
      ],
      i.now,
    );
    const state: State = {
      ...membership,
      ...{ starts, ranges, made, unreadable, skipped },
      ...(incomplete ? { incomplete } : {}),
      ...(skipped === 0 ? {} : { lookedAt }),
      ...(Object.keys(olderThreads).length === 0 ? {} : { olderThreads }),
      ...(Object.keys(limits).length === 0 ? {} : { limits }),
    };
    const built = build(state, looked, names);
    const { given, written, omitted } = built.cut;
    if (given.length + written.length + omitted === 0) {
      const quiet = { wake: false, state: state as unknown as JsonObject };
      if (!isNew) return quiet;
      const gaps = Object.values(ranges).flatMap((x) => x.gaps.map(timesOf));
      const items = restOf(state, built.digest, built.cut, limitsOf(state, built.digest, names));
      const body = {
        title: 'Slack could only be checked in part',
        range: { from: atOf(first), to: i.now, gaps },
        leftOut: 0,
        items,
      };
      return {
        ...quiet,
        card: { kind: 'digest', body },
        labels: { spaces: [space], private: true, untrusted: true, privateSources: [a.id] },
      };
    }
    state.isNews = true;
    // Keep new openings too, even if the run never reads its digest.
    const changed =
      before === null ? channels !== null && unreadable.length > 0 : !isDeepStrictEqual(kept, starts);
    if (changed) this.#saveGate(i, state);
    this.#keep(state, built);
    const labels: Labels = {
      ...{ spaces: [space], private: true, untrusted: true },
      privateSources: [...new Set(looked.map(({ of }) => sourceRef(a.id, of.id)))],
    };
    const forRun: ForRun = { id, account: a.id, cut: built.cut, names: [...built.names] };
    return {
      ...{ wake: true, state: state as unknown as JsonObject, forRun: forRun as unknown as JsonObject },
      ...{ labels, context: contextOf(id, built) },
    };
  };
  #saveGate(i: GateInput, state: Membership): void {
    const key = stateAccount({ bot: i.bot, slug: i.automation });
    this.#p.store().tx((t) => {
      if (liveGate(t, i, state)) saveMembership(t, key, state);
    });
  }
  #accountFor(r: Reader, space: string, given: unknown): Account {
    if (typeof given === 'string') return slackRow(r, given, space);
    const [one, ...more] = this.#p.slack.accounts(space);
    if (one === undefined || more.length > 0 || given !== undefined)
      throw new XinuError(
        'invalid_argument',
        one === undefined ? 'this space has no Slack account' : 'name one Slack account of this space',
        { field: 'gate.params' },
      );
    return one;
  }
  /** Direct messages lead a tie. A full inbox must still leave room for waiting channels. */
  #readable(
    a: Account,
    all: readonly Conversation[],
    channels: readonly string[] | null,
    lookedAt: Readonly<Record<string, number>>,
  ): Conversation[] {
    const order = { dm: 0, group_dm: 1, private: 2, public: 3 } as const;
    return this.#p.store().readTx((r) => {
      const now = slackRow(r, a.id);
      const readable = all.filter(
        (x) => accessOf(r, now, x.id) !== 'none' && (channels === null || channels.includes(x.id)),
      );
      const waiting = readable.toSorted(
        (x, y) =>
          (lookedAt[x.id] ?? 0) - (lookedAt[y.id] ?? 0) ||
          order[x.kind] - order[y.kind] ||
          (x.name < y.name ? -1 : 1),
      );
      const [first, ...rest] = waiting;
      const direct = (x: Conversation) => x.kind.endsWith('dm');
      if (first === undefined || waiting.filter(direct).length > FIRST_DMS) return waiting;
      return [first, ...rest.filter(direct), ...rest.filter((x) => !direct(x))];
    });
  }

  /** Whether a card of this run has told what this check has found. Code writes the id of the digest on each. */
  isTold = (r: Reader, runId: string, saved: Json): boolean => {
    const state = stateIn(saved, null);
    if (state === null) return true;
    const told = r
      .prepare(
        `SELECT 1 FROM cards c JOIN runs x ON x.id = c.run_id, json_each(c.body, '$.items') i
         WHERE x.root_id = ? AND c.kind = 'digest' AND c.state <> 'superseded'
           AND i.value ->> '$.source.ref' = ? LIMIT 1`,
      )
      .get([runId, refOf(state)]);
    return told !== undefined;
  };

  // -- For the run

  /** The digest that was made for this very run. Any other id is none here. */
  async read(runId: string, id: string): Promise<{ digest: SlackDigest; account: string }> {
    const state = this.#stateOf(runId);
    if (state?.id !== id) throw new XinuError('not_found', 'this run has no such digest');
    return { digest: (await this.#madeOf(runId, state)).digest, account: state.account };
  }
  #stateOf(runId: string): State | null {
    return this.#p.store().readTx((r) => stateIn(pendingOf(r, readRun(r, runId)), null));
  }
  /** After a restart: what the check left for this run. */
  #storedFor(runId: string, state: State): Made | undefined {
    const left = this.#p.store().readTx((r) => forRunOf(r, readRun(r, runId))) as unknown as ForRun | null;
    if (left?.id !== state.id || left.account !== state.account) return undefined;
    const made = fromCut(state, left.cut, new Map(left.names));
    this.#keep(state, made);
    return made;
  }
  async #madeOf(runId: string, state: State): Promise<Made> {
    const { slack, store } = this.#p;
    const check = (r: Reader, recheck = false) => {
      const run = readRun(r, runId);
      const changed = recheck && !isDeepStrictEqual(pendingOf(r, run), state);
      if (!isActive(run.state) || cancelledBy(run) !== null || changed)
        throw new XinuError('superseded', 'The Slack digest changed since the check');
      const a = slackRow(r, state.account);
      if (a.paused || a.state !== 'ok')
        throw new XinuError('paused', 'the Slack account is paused or unavailable');
      if (state.signIn !== undefined && signInOf(r, a) !== state.signIn)
        throw new XinuError('superseded', 'the Slack account changed since the check');
      const closed = new Set(
        Object.keys(state.made).filter(
          (id) => accessOf(r, a, id) === 'none' || (configOf(a).reopened?.[id] ?? 0) > state.at,
        ),
      );
      return { a, closed };
    };
    const current = (recheck = false) => store().readTx((r) => check(r, recheck));
    const { a, closed } = current();
    const there = this.#kept.get(state.id)?.made ?? this.#storedFor(runId, state);
    const retire = (left: readonly string[]): void => {
      current(true);
      for (const id of left) if (state.made[id] !== undefined) closed.add(id);
      this.#retire(runId, state, left);
      // A later error may prevent the filtered digest from replacing this copy.
      this.#kept.delete(state.id);
    };
    // Slack answers so many questions in a minute. A room for which it had no time comes with the next digest.
    const until = this.#p.clock.elapsed() + MOST_CARD_MS;
    let busy: SlackBusy | null = null;
    const late = new Set<string>();
    const inTime = async <T>(id: string, ask: (mostWaitMs: number) => Promise<T>): Promise<T | null> => {
      try {
        if (busy === null) return await ask(Math.max(0, until - this.#p.clock.elapsed()));
      } catch (e) {
        if (!(e instanceof SlackBusy)) throw e;
        busy = e;
      }
      late.add(id);
      return null;
    };
    /** Null: the owner has left it, or Slack had no time for it. */
    const roomOf = async (c: Credentials, id: string): Promise<Conversation | 'unsure' | null> => {
      const refused = new Set<string>();
      const found = await inTime(id, (mostWaitMs) => slack.byId(c, a, [id], refused, { mostWaitMs }));
      if (refused.size > 0) return 'unsure';
      if (found?.length === 0) retire([id]);
      return found?.[0] ?? null;
    };
    const postpone = (rooms: readonly string[]): void => {
      if (busy === null || late.size === 0) return;
      if (rooms.every((id) => late.has(id) || closed.has(id))) throw busy;
      current(true);
      this.#postpone(runId, state, [...late]);
      this.#kept.delete(state.id);
      for (const id of late) closed.add(id);
    };
    const inDigest = there === undefined ? [] : roomsIn(there.cut);
    // A local read setting can outlive membership. A partial list alone proves no departure.
    const uncertain = await slack.at(a, async (c) => {
      const { all, isWhole } = await slack
        .joined(c, a, { mostWaitMs: MOST_CARD_MS / 2 })
        .catch((e: unknown) => {
          // Those of this digest can still be asked for one by one.
          if (e instanceof SlackBusy) return { all: [], isWhole: false };
          throw e;
        });
      const ids = new Set(all.map((of) => of.id));
      if (isWhole) {
        const left = Object.keys(state.starts ?? state.made).filter((id) => !ids.has(id));
        if (left.length > 0) retire(left);
        return false;
      }
      // Those of a digest that has to be read again are asked for one by one below.
      let isUnsure = false;
      for (const id of inDigest)
        if (!closed.has(id) && !ids.has(id) && (await roomOf(c, id)) === 'unsure') isUnsure = true;
      return isUnsure;
    });
    for (const id of current(true).closed) closed.add(id);
    if (uncertain) throw new MembershipUncertain();
    postpone(inDigest);
    if (there !== undefined) {
      if (closed.size === 0 && this.#kept.has(state.id)) return there;
      const visible = (thread: Ranked) => !closed.has(thread.channelId);
      const omittedBy = Object.fromEntries(
        Object.entries(there.cut.omittedBy).filter(([id]) => !closed.has(id)),
      );
      const cut = {
        given: there.cut.given.filter(visible),
        written: there.cut.written.filter(visible),
        omittedBy,
        omitted: Object.values(omittedBy).reduce((sum, n) => sum + n, 0),
      };
      const names = new Map([...there.names].filter(([id]) => !closed.has(id) || late.has(id)));
      const made = fromCut(
        { ...state, unreadable: [...new Set([...there.digest.unreadable, ...closed])] },
        cut,
        names,
      );
      this.#keep(state, made);
      return made;
    }
    const looked = await slack.at(a, async (c) => {
      const all: Looked[] = [];
      for (const [id, ranges] of Object.entries(state.made)) {
        if (closed.has(id)) continue;
        slack.mustBeOn(a, id);
        const of = await roomOf(c, id);
        if (of === 'unsure') throw new MembershipUncertain();
        if (of === null) continue;
        const news = await inTime(id, async (mostWaitMs) => {
          const read: News[] = [];
          for (const window of ranges)
            read.push(
              await newsOf(slack, c, a, of, {
                ...{ window, now: state.at, pages: PAGES, back: PAGES, mostWaitMs },
              }),
            );
          return read;
        });
        if (news !== null) all.push({ of, news });
      }
      return all;
    });
    postpone(Object.keys(state.made));
    const blocked = current(true).closed;
    const visible = looked.filter(({ of }) => !blocked.has(of.id));
    const names = new Map(visible.map(({ of }) => [of.id, of.name]));
    const made = build(
      { ...state, unreadable: [...new Set([...state.unreadable, ...blocked])] },
      visible,
      names,
    );
    this.#keep(state, made);
    return made;
  }
  #retire(runId: string, state: State, left: readonly string[]): void {
    this.#change(runId, state, () => {
      const unreadable = new Set(state.unreadable);
      for (const id of left) {
        if (state.made[id] !== undefined) unreadable.add(id);
        delete state.starts?.[id];
        delete state.ranges[id];
        delete state.made[id];
        delete state.lookedAt?.[id];
        delete state.olderThreads?.[id];
      }
      state.unreadable = [...unreadable];
    });
  }
  /** The card names them, and what was found there is read anew by the next digest. */
  #postpone(runId: string, state: State, rooms: readonly string[]): void {
    this.#change(runId, state, () => {
      state.unreadable = [...new Set([...state.unreadable, ...rooms])];
      for (const id of rooms) {
        const [known, read] = [state.ranges[id], state.made[id]];
        if (known !== undefined && read !== undefined) state.ranges[id] = untold(known, read);
        delete state.made[id];
      }
    });
  }
  /** Settlement takes the pending cursor, even if the card no longer mentions a former room.
   * Match the exact digest we read so a concurrent check or cancellation cannot be overwritten. */
  #change(runId: string, state: State, change: () => void): void {
    const before = JSON.stringify(state);
    change();
    this.#p.store().tx((t) => {
      const updated = t
        .prepare(
          `UPDATE cursors SET position = ?
           WHERE position = ? AND (account_id, stream) = (
             SELECT 'aut:' || o.bot || '/' || o.automation, 'pending:' || o.id
             FROM occurrences o JOIN runs x ON x.occurrence_id = o.id WHERE x.id = ? AND o.state = 'running')
           RETURNING account_id`,
        )
        .get([t.clean(JSON.stringify(state), null), before, runId]);
      if (updated === undefined)
        throw new XinuError('superseded', 'The Slack digest changed since the check');
      saveMembership(t, String(updated['account_id']), state);
      // It still has the words of a room that is not in it any more.
      dropForRun(t, { id: runId });
    });
  }
  #keep(state: State, made: Made): void {
    for (const old of [...this.#kept.keys()].slice(0, Math.max(0, this.#kept.size - MOST_KEPT + 1)))
      this.#kept.delete(old);
    this.#kept.set(state.id, { account: state.account, made });
  }

  /** What the model said of these messages, held against what code knows of them (rule 14). */
  checked = async (runId: string, card: DigestCard): Promise<DigestCard | null> => {
    const state = this.#stateOf(runId);
    if (state === null) return null;
    const { input, digest, cut, names } = await this.#madeOf(runId, state);
    const known = new Set(input.items.map((i) => i.ref));
    const isOurs = (i: DigestItem): boolean => i.source.kind === 'slack' && known.has(i.source.ref);
    const items = card.items.filter(isOurs);
    const range = rangeOf(state, card.range);
    const put = checkDigest({ ...card, range: { ...range, gaps: [] }, items }, input);
    const limits = limitsOf(state, digest, names);
    return {
      ...put,
      title: limits.length > 0 || put.leftOut > 0 ? modest(put.title) : put.title,
      items: [
        ...put.items.map((i) => ({ ...sorted(i, input.id), source: { ...i.source, kind: 'slack' } })),
        ...card.items.filter((i) => i.source.kind !== 'slack'),
        ...restOf(state, digest, cut, limits),
      ],
    };
  };
  /** The times of which a digest of this run cannot speak. Of old threads its card speaks in words, as the rest was read. */
  gaps = (runId: string, from: number, to: number): DigestGap[] =>
    Object.values(this.#stateOf(runId)?.ranges ?? {})
      .flatMap((x) => x.gaps.filter((g) => g.why !== 'old_thread'))
      .map(timesOf)
      .filter((g) => g.from < to && from < g.to)
      .map((g) => ({ source: 'slack', ...g }));
}

function liveGate(r: Reader, i: GateInput, state: Membership): boolean {
  // A started occurrence stays due until the scheduler gets its answer, even after the owner stops it.
  const automation = findAutomation(r, { bot: i.bot, slug: i.automation });
  if (!automation?.enabled || automation.holds.length > 0) return false;
  const live = r
    .prepare(
      `SELECT 1 FROM occurrences WHERE id = ? AND bot = ? AND automation = ?
       AND state = 'due' AND started_at IS NOT NULL`,
    )
    .get([i.occurrenceId, i.bot, i.automation]);
  return live !== undefined && signInOf(r, slackRow(r, state.account)) === state.signIn;
}

// signInOf names epoch.binding.slot. Only settled positions may follow a person to a new slot.
function sameBinding(a: string | undefined, b: string | undefined): boolean {
  if (a === b) return true;
  return a !== undefined && b !== undefined && a.replace(/\.\d+$/, '') === b.replace(/\.\d+$/, '');
}

/** Membership outlives an unsuccessful run. Only a delivered card may advance coverage. */
function saveMembership(t: Tx, key: string, state: Membership): void {
  const row = t.prepare("SELECT position FROM cursors WHERE account_id = ? AND stream = 'state'").get([key]);
  const { id, account, signIn, at, first, starts } = state;
  if (starts === undefined) return;
  if (row === undefined) {
    if (state.previous !== undefined) return;
    const initial = {
      ...{ id, account, signIn, at, first, starts },
      ...{ ranges: {}, made: {}, unreadable: [], skipped: 0 },
    };
    t.prepare("INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, 'state', ?, ?)").run(
      [key, t.clean(JSON.stringify(initial), null), at],
    );
    return;
  }
  const saved = stateIn(JSON.parse(String(row['position'])), account);
  if (saved === null || saved.id !== (state.previous ?? id)) return;
  if (!sameBinding(saved.signIn, signIn)) return;
  for (const room of Object.keys(saved.starts ?? saved.ranges)) {
    if (starts[room] === saved.starts?.[room]) continue;
    delete saved.ranges[room];
    delete saved.made[room];
    delete saved.lookedAt?.[room];
    delete saved.olderThreads?.[room];
  }
  saved.starts = starts;
  t.prepare("UPDATE cursors SET position = ? WHERE account_id = ? AND stream = 'state'").run([
    t.clean(JSON.stringify(saved), null),
    key,
  ]);
}

function build(state: State, looked: readonly Looked[], names: Map<string, string>): Made {
  const all: Ranked[] = looked.flatMap(({ of, news }) => threadsOf(of, state.account, news));
  return fromCut(state, capped(all), names);
}
function fromCut(state: State, cut: Cut, names: Map<string, string>): Made {
  const input: DigestInput = { id: state.id, omitted: cut.omitted, items: itemsOf(state.account, cut) };
  return {
    ...{ cut, input, names },
    digest: {
      ...input,
      ranges: state.ranges,
      threads: inOrder(cut.given).map(({ ref, rank, channelId, channelName, permalink, seen, unread }) => ({
        ...{ ref, rank, channelId, channelName, permalink, seen, unread },
      })),
      omittedBy: cut.omittedBy,
      unreadable: state.unreadable,
      ...(state.incomplete ? { incomplete: true } : {}),
    },
  };
}
/** One line without a word of anybody: how much there is, and how it is read. */
function contextOf(id: string, { cut, input }: Made): string {
  const count = (rank: number): number => cut.given.filter((t) => t.rank === rank).length;
  return [
    `Slack digest ${id}: ${count(1)} direct or naming the owner, ${count(2)} in threads the owner wrote in, ${count(3)} other questions, ${count(4)} others; ${input.omitted} messages left out.`,
    `Read it with the tool slack, operation history, {"digest":"${id}"}. Make one digest of it with \`send_card\`: one item for each thread, \`source\` {"kind":"slack","ref":"<its ref>"}, a summary of one line that begins with "Decided:" where something was decided, and \`asksOwner\` where somebody waits for the owner's answer.`,
  ].join(' ');
}
function rangeOf(state: State, given: { from: number; to: number }): { from: number; to: number } {
  // The card clips gaps to this range. A burst can leave its oldest interval entirely unread.
  const gaps = Object.values(state.ranges).flatMap((x) => x.gaps.filter((g) => g.why !== 'old_thread'));
  const ranges = [...Object.values(state.made).flat(), ...gaps];
  if (ranges.length === 0) return given;
  const from = ranges.reduce((start, r) => Math.min(start, atOf(r.afterTs)), state.at);
  return { from, to: state.at };
}
/** Whatever this digest does not speak of, in words of ours. Replies in old threads always belong to it: nothing tells of them. */
function limitsOf(state: State, digest: SlackDigest, names: ReadonlyMap<string, string>): string[] {
  const { unreadable } = digest;
  const named = unreadable
    .slice(0, MOST_NAMED)
    .map((id) => names.get(id) ?? id)
    .join(', ');
  const more = unreadable.length - MOST_NAMED;
  const older = Object.entries(state.olderThreads ?? {});
  const cutOff = older
    .slice(0, MOST_NAMED)
    .map(([id, { before }]) => `${names.get(id) ?? id} (threads that began before ${dayOf(before)})`)
    .join(', ');
  return [
    'Not read: replies in threads older than 14 days.',
    ...(state.incomplete ? [LIST_LIMIT] : []),
    ...(older.length === 0
      ? []
      : [
          `Too much was written to look for new replies in older threads of: ${cutOff}${older.length > MOST_NAMED ? ` and ${older.length - MOST_NAMED} more` : ''}.`,
        ]),
    ...(unreadable.length === 0
      ? []
      : [`Could not be read: ${named}${more > 0 ? ` and ${more} more` : ''}.`]),
    ...(state.skipped === 0
      ? []
      : [
          `Not looked at this time: ${state.skipped} ${state.skipped === 1 ? 'conversation' : 'conversations'}.`,
        ]),
  ];
}
/** The last item of the card, written by code alone: what was left out of each conversation, and what was not read. */
function restOf(state: State, digest: SlackDigest, cut: Cut, limits: readonly string[]): DigestItem[] {
  const nameOf = new Map([...cut.given, ...cut.written].map((t) => [t.channelId, placeOf(t)]));
  const lines = Object.entries(digest.omittedBy).map(
    ([id, n]) => `${nameOf.get(id) ?? id}: ${n} more ${n === 1 ? 'message' : 'messages'}`,
  );
  return [
    {
      ...{ id: `${state.id}:rest`, title: 'What this does not cover', section: 'for information' },
      summary: [...lines.slice(0, MOST_NAMED), ...limits].join('\n'),
      source: { kind: 'slack', ref: refOf(state) },
      ...{ asksOwner: false, actions: ['dismiss'] },
    },
  ];
}
/** Every room that this digest gives or counts. */
const roomsIn = ({ given, written, omittedBy }: Cut): string[] => [
  ...new Set([...[...given, ...written].map((t) => t.channelId), ...Object.keys(omittedBy)]),
];
const refOf = (s: Pick<State, 'account' | 'id'>): string => `${s.account}/${s.id}`;
const dayOf = (ts: string): string =>
  `${new Date(atOf(ts)).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const DECIDED = /^\s*decided:\s*/i;
/** The part of the card that an item stands in. What the model left out was meant for the owner, so it is not hidden below. */
function sorted(i: DigestItem, digest: string): DigestItem {
  if (i.asksOwner || i.id.startsWith(`${digest}:`)) return { ...i, section: 'needs your reply' };
  return DECIDED.test(i.summary)
    ? { ...i, section: 'decisions', summary: i.summary.replace(DECIDED, '') }
    : { ...i, section: 'for information' };
}
/** A title that promises more than was read is replaced by one that says only what this is. */
const modest = (title: string): string =>
  /\b(?:all|everything|every|nothing (?:else|more)|complete(?:ly)?|full|entire|whole|caught up)\b/i.test(
    title,
  )
    ? 'From Slack'
    : title;

function channelsIn({ channels }: JsonObject): string[] | null {
  if (channels === undefined) return null;
  const all = Array.isArray(channels)
    ? channels.filter((x) => typeof x === 'string' && isConversation(x))
    : [];
  if (!Array.isArray(channels) || all.length === 0 || all.length !== channels.length || all.length > 200)
    throw new XinuError('invalid_argument', 'channels names conversations of Slack by their ids', {
      field: 'gate.params',
    });
  return all as string[];
}
/** `account`: of another one it says nothing. */
function stateIn(v: unknown, account: string | null): State | null {
  if (typeof v !== 'object' || v === null) return null;
  const s = v as Partial<State>;
  if (typeof s.id !== 'string' || typeof s.account !== 'string' || typeof s.first !== 'string') return null;
  if (!s.id.startsWith('dig_') || !isTs(s.first) || (account !== null && s.account !== account)) return null;
  return s as State;
}

/** The message behind an item, as the `thread` of a draft takes it. */
export function threadOfRef(
  ref: string,
): ({ channel: string; account: string } & Record<string, string>) | null {
  const [account = '', conversation = '', ts = '', threadTs = ts, ...more] = ref.split('/');
  if (!/^acc_[0-9A-Z]{26}$/.test(account) || !isConversation(conversation) || more.length > 0) return null;
  return isTs(ts) && isTs(threadTs) ? { channel: 'slack', account, conversation, threadTs, ts } : null;
}
