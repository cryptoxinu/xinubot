import type { Account } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import { pause } from '../../clock.ts';
import { SlackBusy } from '../../connectors/slack/api.ts';
import { type SlackConnector, type SlackMessage, configOf, tsAt } from '../../connectors/slack/index.ts';
import type { Under } from '../../connectors/shared/account-work.ts';
import { type Said, byOne, datesAround, dayBounds, dayIn, itemsOf, textOf } from './day.ts';
import type { Clock } from '../../ports.ts';
import type { FeedItem, Look, Somebody, WikiFeed } from './types.ts';

/** What Slack gives of one search, and what is read of a conversation on one day. */
const MOST = 100;
/** Slack takes only so many questions a minute. At night there is time to wait for the next ones, and an end to that too. */
const MOST_WAITS = 30;
const LONGEST_WAIT_MS = 2 * 60_000;

interface Found {
  items: SlackMessage[];
  isWhole: boolean;
}
/** What holds for all the days of one night, so that it is asked once. */
interface Known {
  direct: ReadonlyMap<string, Somebody>;
  isWhole: boolean;
  /** What the owner wrote in all of them. Null: more than one search gives, so each day is searched by itself. */
  own: Found | null;
  waits: number;
}

/** Slack: where the owner wrote on a day, and their direct conversations with whoever has a page (rule 43). */
export function slackFeed(slack: () => SlackConnector, clock: Clock): WikiFeed {
  const nights = new WeakMap<Look, Known>();
  const somebody = (a: Account, m: Pick<SlackMessage, 'authorId' | 'authorName'>): Somebody => ({
    handle: { kind: 'slack_user', value: m.authorId, accountId: a.id },
    name: m.authorName === '' ? null : m.authorName,
  });
  /** What was said there on the day. A thread that began before it is in no list of the conversation. */
  async function saidIn(
    a: Account,
    day: { conversation: string; from: number; to: number; threads: readonly string[] },
    under: Under,
  ): Promise<{ said: Said[]; isCut: boolean }> {
    const owner = configOf(a).ownerUserId;
    const { conversation, from, to } = day;
    const listed = await slack().history(
      a,
      conversation,
      { afterTs: tsAt(from - 1), beforeTs: tsAt(to), limit: MOST },
      under,
    );
    let isCut = listed.length >= MOST;
    const all = new Map(listed.map((m) => [m.ts, m]));
    for (const thread of day.threads) {
      const { messages, leftOut } = await slack().thread(a, conversation, thread, MOST, under);
      isCut ||= leftOut !== 0;
      for (const m of messages) all.set(m.ts, m);
    }
    const said = [...all.values()]
      .filter((m) => m.at >= from && m.at < to && m.authorId !== '')
      .map((m) => ({ at: m.at, by: m.authorId === owner ? null : somebody(a, m), text: m.text }));
    return { said, isCut };
  }
  const ownFrom = async (a: Account, span: { from: number; to: number }, under: Under): Promise<Found> => {
    const { after, before } = datesAround(span.from, span.to);
    const owner = configOf(a).ownerUserId ?? '';
    return slack().search(a, `from:<@${owner}> after:${after} before:${before}`, MOST, under);
  };
  async function knownFor(a: Account, day: string, under: Under, look: Look): Promise<Known> {
    const there = nights.get(look);
    if (there !== undefined) return there;
    const { all, isWhole } = await slack().at(a, (c) => slack().joined(c, a), under);
    const direct = new Map(
      all.flatMap((x): [string, Somebody][] =>
        x.kind === 'dm' && x.user !== null ? [[x.id, somebody(a, { authorId: x.user, authorName: '' })]] : [],
      ),
    );
    const span = { from: dayBounds(day, look.zone).from, to: dayBounds(look.last, look.zone).to };
    const own = await ownFrom(a, span, under);
    const known: Known = { direct, isWhole, own: own.items.length >= MOST ? null : own, waits: 0 };
    nights.set(look, known);
    return known;
  }
  /** Asks again once Slack has had its rest. */
  async function patient<T>(ask: () => Promise<T>, known: Known, signal?: AbortSignal): Promise<T> {
    for (;;)
      try {
        return await ask();
      } catch (e) {
        if (!(e instanceof SlackBusy) || known.waits >= MOST_WAITS || signal?.aborted === true) throw e;
        known.waits += 1;
        await pause(clock, Math.min(e.restMs, LONGEST_WAIT_MS), signal);
      }
  }
  return {
    ...{ kind: 'slack', wholeDays: true },
    accounts: (space) =>
      slack()
        .accounts(space)
        .filter((a) => configOf(a).ownerUserId !== undefined),
    async scan(a, day, under, look) {
      const owner = configOf(a).ownerUserId ?? '';
      const { from, to } = dayBounds(day, look.zone);
      const known = await knownFor(a, day, under, look);
      const { direct } = known;
      const own = known.own ?? (await patient(() => ownFrom(a, { from, to }, under), known, under.signal));
      const threads = new Map<string, Set<string>>();
      for (const m of own.items) {
        if (m.at < from || m.at >= to || m.authorId !== owner) continue;
        const begun = threads.get(m.channelId) ?? new Set<string>();
        threads.set(m.channelId, m.threadTs === null ? begun : begun.add(m.threadTs));
      }
      for (const [id, other] of direct)
        if (!threads.has(id) && look.hasPage(other.handle)) threads.set(id, new Set());
      const items: FeedItem[] = [];
      let isCut = !known.isWhole || !own.isWhole || own.items.length >= MOST;
      for (const [conversation, begun] of threads) {
        const place = { conversation, from, to, threads: [...begun] };
        const found = await orClosed(patient(() => saidIn(a, place, under), known, under.signal));
        if (found === null) continue;
        isCut ||= found.isCut;
        items.push(...itemsOf(a, place, found.said, direct.get(conversation) ?? null));
      }
      return { items, isCut };
    },
    async read(a, s, under) {
      const day = dayIn(s.ref?.item);
      if (day === null) return 'gone';
      const found = await orClosed(saidIn(a, { threads: [], ...day }, under));
      const text = found === null ? '' : textOf(byOne(found.said, day.by));
      return text === '' ? 'gone' : { text };
    },
  };
}
/** Null: the owner has left it or closed it to bots, or it is not there any more. */
async function orClosed<T>(work: Promise<T>): Promise<T | null> {
  try {
    return await work;
  } catch (e) {
    if (e instanceof XinuError && (e.code === 'not_found' || e.code === 'policy_blocked')) return null;
    throw e;
  }
}
