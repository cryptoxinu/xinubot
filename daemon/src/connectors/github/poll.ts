import type { Json } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { ConnectionError } from '../../connections/oauth.ts';
import { XinuError } from '../../errors.ts';
import type { Watch } from '../../scheduler/triggers/port.ts';
import type {
  GitHubFailure,
  GitHubLimit,
  GitHubList,
  GitHubReached,
  GitHubReads,
  GitHubReview,
  GitHubRun,
} from './client.ts';
import { type GitHubTold, TOLD_BYTES, githubTells } from './notices.ts';
import type { GitHubAccess } from './source.ts';
import { type GitHubLook, type GitHubPages, type GitHubWatch, githubLook } from './watcher.ts';

const DAY_MS = 86_400_000;
const MOST_POSITIONS = 128;
/** Of one look, over all its lists. */
const MOST_READS = 60;
/**
 * Of one look, for all its reads. The scheduler drops a look after a minute, with all that it read. The rest
 * of that minute is for the sign-in before the reads and the position after them.
 */
const READ_MS = 45_000;
/** Of that, what first pages leave when a list has further ones. */
const LATER_MS = 10_000;
type List = GitHubFailure | 'reviews';
/** `isLong`: it has further pages, so that it takes a turn to see it whole. */
type Last = { etag: string | null; more: boolean; isLong: boolean };
type Previous = Partial<Record<List, Last>>;
type Saved = Record<string, Previous>;
/** What only this process knows of a position. `first` as in the position, after a look that came to nothing. */
type Known = { lists: Saved; first?: number };
/** Places are those among all lists of the watch. */
type Checkpoint = {
  position: Json;
  retry: Record<string, number>;
  /** The list that has further pages and goes on first, and how far it came. */
  turn?: number;
  reached?: GitHubReached;
  /** The first one whose first page did not fit into the last look. The other lists begin here. */
  first?: number;
  /** What the owner has been told. */
  told?: GitHubTold;
};
type Listed = { name: string; id: string; place: number };
/** A list whose first page was read. */
type Reading = Listed &
  (
    { kind: GitHubFailure; list: GitHubList<GitHubRun> } | { kind: 'reviews'; list: GitHubList<GitHubReview> }
  );

/** All of them once, beginning at this place. */
function ringFrom<T extends Listed>(lists: readonly T[], place: number): T[] {
  const first = Math.max(
    0,
    lists.findIndex((r) => r.place >= place),
  );
  return [...lists.slice(first), ...lists.slice(0, first)];
}

/** The next look goes on with this list, from where this look came. */
type Turn = Pick<Checkpoint, 'turn' | 'reached'>;

/**
 * See one long list through after another. The one whose turn it is has all it needs. Of the others, one that needs
 * more than what is left lets the shorter ones go before it, and takes what they leave.
 *
 * Only the first one keeps what it reached, and with it its turn. When it came no further, as one that moves all the
 * time, another one begins the next look. `unread`: long lists that this look did not come to. They have a turn as well.
 */
async function shareOut(
  readings: readonly Reading[],
  unread: readonly Listed[],
  turn: number,
  reads: GitHubReads,
  /** False when it stopped before the end of the list. */
  goOn: (r: Reading, may: () => boolean) => Promise<boolean>,
): Promise<Turn> {
  const [first, ...others] = ringFrom(inPlaces(readings), turn);
  const open: Listed[] = [...unread];
  if (first) {
    const before = JSON.stringify(first.list.reached);
    const isThrough = await goOn(first, () => reads.left > 0);
    const short: Reading[] = [];
    for (const r of others) if (!(await goOn(r, () => r.list.needs <= reads.left))) short.push(r);
    for (const r of short) await goOn(r, () => reads.left > 0);
    const { reached } = first.list;
    if (!isThrough && reached && JSON.stringify(reached) !== before) return { turn: first.place, reached };
    open.push(...short);
  }
  // When every list was seen through, still let another one begin.
  const next = ringFrom(inPlaces(open), turn)[0] ?? others[0] ?? first;
  return next ? { turn: next.place } : {};
}
const inPlaces = <T extends Listed>(lists: readonly T[]): T[] => lists.toSorted((a, b) => a.place - b.place);

/** GitHub refuses one resource to the token. Whether that goes for the account, the other answers show. */
const isDenied = (e: unknown): e is ConnectionError =>
  e instanceof ConnectionError && e.reason === 'more_access_needed';

/** What says something about one list alone: no answer, or one that is refused, unreadable or too large. */
const isOfOneList = (e: XinuError): boolean =>
  ['timeout', 'provider_error', 'tool_failed', 'unsupported'].includes(e.code) || isDenied(e);

/**
 * A validator says nothing about a position we haven't committed. Bind it to exactly what the scheduler
 * gives back, including which watch and sign-in. Eviction or restart costs one unconditional read. No
 * response header or branch name goes into the 64 KiB shared by the watcher, the daily retry times and
 * the digests of the one list that is half read.
 */
export function githubPoll() {
  const cache = new Map<string, Known>();
  function remember(position: string, known: Known): void {
    cache.delete(position);
    cache.set(position, known);
    if (cache.size <= MOST_POSITIONS) return;
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  async function look(
    limit: GitHubLimit,
    w: Watch,
    access: GitHubAccess,
    watch: GitHubWatch,
    state: Json,
    now: number,
  ): Promise<GitHubLook> {
    const key = (position: Json) => sha256Hex(JSON.stringify([w.bot, w.slug, w.member, watch, position]));
    const known = cache.get(key(state));
    const prior = known?.lists;
    const previous = state as Checkpoint | null;
    const retry: Checkpoint['retry'] = {};
    const next: Saved = {};
    const answers: Record<string, GitHubPages> = {};
    const gaps = new Set<string>();
    const { client, credentials } = access;
    const lists: List[] = [];
    if (watch.what.includes('check_failed')) lists.push('failure', 'timed_out');
    if (watch.what.includes('review_asked')) lists.push('reviews');
    const ownerId = watch.owner.id;
    const readings: Reading[] = [];
    let failure: XinuError | undefined;
    /** What one list or repository can fail with. Anything else ends the look. */
    const failed = (error: unknown, name: string, id: string): void => {
      if (!(error instanceof XinuError)) throw error;
      gaps.add(name);
      if (error.code === 'not_found') {
        // An account that is gone says the same. Its key is looked up again, which throws then.
        credentials.entry('token');
        retry[id] = now + DAY_MS;
        return;
      }
      // Authentication, throttling and cancellation apply to the whole account.
      if (!isOfOneList(error)) throw error;
      failure = error;
    };
    /** Whether a read ended because the time of the look was over. If the caller ended it, the look ends. */
    const isCut = (error: unknown): boolean => {
      credentials.signal?.throwIfAborted();
      if (limit.left() > 0 && !limit.signal.aborted) return false;
      return error instanceof XinuError && ['timeout', 'tool_failed', 'paused'].includes(error.code);
    };

    const waiting: (Listed & { kind: List })[] = [];
    for (const [i, [name, repo]] of Object.entries(watch.repos).entries()) {
      const id = `${watch.account}:${ownerId}:${repo.id}`;
      const until = previous?.retry[id];
      if (until !== undefined && until > now) {
        retry[id] = until;
        gaps.add(name);
        continue;
      }
      for (const [j, kind] of lists.entries()) waiting.push({ name, id, kind, place: i * lists.length + j });
    }

    // The first page of every list comes before a second page of any, except that one list is always seen
    // through. What that takes is kept for it, and first pages that then do not fit come first in the next look.
    const isTurn = (at: Listed) => at.place === previous?.turn;
    const inOrder = [
      ...waiting.filter(isTurn),
      ...ringFrom(waiting, known?.first ?? previous?.first ?? 0).filter((at) => !isTurn(at)),
    ];
    const canGoOn = (r: Reading) => r.list.next && retry[r.id] === undefined;
    const unread: Listed[] = [];
    let asked = 0;
    let cut: number | undefined;
    const denied = new Map<boolean, ConnectionError>();
    for (const { kind, ...at } of inOrder) {
      const { name, id, place } = at;
      if (retry[id] !== undefined) continue;
      credentials.signal?.throwIfAborted();
      const last = prior?.[name]?.[kind];
      const further = readings.find(canGoOn);
      const ms = limit.left();
      if (
        cut === undefined &&
        ms > (further ? LATER_MS : 0) &&
        asked + (further?.list.most ?? 0) < MOST_READS
      ) {
        asked++;
        try {
          const from = { etag: last?.etag, ms, reached: isTurn(at) ? previous?.reached : undefined };
          if (kind === 'reviews')
            readings.push({ ...at, kind, list: await client.reviews(credentials, name, ownerId, from) });
          else readings.push({ ...at, kind, list: await client.runs(credentials, name, kind, from) });
          continue;
        } catch (error) {
          // Leave an unanswered list out. An empty list would withdraw every request on it.
          if (!isCut(error)) {
            failed(error, name, id);
            if (isDenied(error)) denied.set(kind === 'reviews', error);
            continue;
          }
        }
      }
      // Nothing was left for this one. What is known of it still holds.
      cut ??= place;
      gaps.add(name);
      if (last) (next[name] ??= {})[kind] = last;
      if (last?.isLong) unread.push(at);
    }
    // Runs and pull requests are permissions of their own. One that no repository gives, the token lacks.
    if (cut === undefined)
      for (const [reviews, error] of denied)
        if (!readings.some((r) => (r.kind === 'reviews') === reviews)) throw error;
    const first = cut === undefined ? {} : { first: cut };
    if (!readings.length && (failure || cut !== undefined)) {
      // The position stays, and the lists that took all the time do not come first again.
      if (cut !== undefined) remember(key(state), { lists: prior ?? {}, ...first });
      throw failure ?? new XinuError('timeout', 'GitHub took too long', { reason: 'timeout' });
    }

    const reads: GitHubReads = { left: limit.left() > 0 ? MOST_READS - asked : 0, signal: limit.signal };
    const long = readings.filter(canGoOn);
    const turn = await shareOut(long, unread, previous?.turn ?? 0, reads, async ({ name, id, list }, may) => {
      while (list.next && retry[id] === undefined) {
        credentials.signal?.throwIfAborted();
        if (limit.left() <= 0 || !may()) return false;
        try {
          await list.goOn(reads);
        } catch (error) {
          // The pages before this one still count. The list stays partial.
          if (isCut(error)) return false;
          failed(error, name, id);
          return true;
        }
      }
      return true;
    });

    for (const r of readings) {
      const { name, kind } = r;
      const pages = (answers[name] ??= {});
      if (r.kind === 'reviews') pages.reviews = { ownerId, page: r.list.page };
      else pages[r.kind] = r.list.page;
      const { items, etag, more: partial } = r.list.page;
      const more = items === null ? prior?.[name]?.[kind]?.more === true : partial;
      if (more) gaps.add(name);
      (next[name] ??= {})[kind] = { etag, more, isLong: long.includes(r) };
    }
    credentials.signal?.throwIfAborted();
    const rest = { retry, ...turn, ...first };
    const names = Object.keys(watch.repos);
    const reserved =
      Buffer.byteLength(JSON.stringify({ position: null, ...rest, told: {} })) + names.length * TOLD_BYTES;
    const found = githubLook(watch, previous?.position ?? null, answers, now, reserved);
    // GitHub would say that nothing has changed on such a list, and what waits there would never be found.
    for (const name of found.deferred) {
      const last = next[name]?.reviews;
      if (last) last.etag = null;
    }
    const gone = names.filter((name) => retry[`${watch.account}:${ownerId}:${watch.repos[name]?.id}`]);
    const behind = found.behind.filter((name) => !gone.includes(name));
    const { tells, told } = githubTells(watch.repos, { ...found, gone, behind }, previous?.told ?? {}, now);
    const checkpoint = { position: found.state, ...rest, ...(Object.keys(told).length ? { told } : {}) };
    remember(key(checkpoint), { lists: next });
    return { ...found, state: checkpoint, tells, gaps: [...new Set([...gaps, ...found.gaps])] };
  }
  return (
    w: Watch,
    access: GitHubAccess,
    watch: GitHubWatch,
    state: Json,
    now: number,
    /** What the sign-in has taken already of the time of this look. */
    spentMs = 0,
  ): Promise<GitHubLook> =>
    access.client.within(READ_MS - spentMs, (limit) => look(limit, w, access, watch, state, now));
}
