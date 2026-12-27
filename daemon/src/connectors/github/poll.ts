import type { Json } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { ConnectionError } from '../../connections/oauth.ts';
import { XinuError } from '../../errors.ts';
import type { Watch } from '../../scheduler/triggers/port.ts';
import type {
  GitHubFailure,
  GitHubLimit,
  GitHubList,
  GitHubReads,
  GitHubReview,
  GitHubRun,
} from './client.ts';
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
type List = GitHubFailure | 'reviews';
type Last = { etag: string | null; more: boolean };
type Previous = Partial<Record<List, Last>>;
type Saved = Record<string, Previous>;
/**
 * What only this process knows of a position. `first` is the place of the first list that the last look had
 * no time for. The next look begins there.
 */
type Known = { lists: Saved; first?: number };
/** `turn` is the place, among all lists of the watch, of the one that goes on first in the next look. */
type Checkpoint = { position: Json; retry: Record<string, number>; turn?: number };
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

/**
 * See one partial list through after another, beginning where the last look left off. Every look starts a
 * list at its second page again, so a page for each of them would never bring anybody to the third. A list
 * that needs more than what is left lets the shorter ones go before it, and takes what they leave.
 *
 * Returns where the next look begins: at the first list that was not seen through. The one that began this
 * look had everything there was, so it goes behind the others even when that was not enough.
 */
async function shareOut(
  partial: readonly Reading[],
  turn: number,
  reads: GitHubReads,
  /** False when it stopped before the end of the list. */
  goOn: (r: Reading, may: () => boolean) => Promise<boolean>,
): Promise<number> {
  const ring = ringFrom(partial, turn);
  if (!ring.length || reads.left <= 0) return turn;
  const short: Reading[] = [];
  for (const r of ring) if (!(await goOn(r, () => r.list.needs <= reads.left))) short.push(r);
  for (const r of short) await goOn(r, () => reads.left > 0);
  // When every list was seen through, still let another one begin.
  return (short.find((r) => r !== ring[0]) ?? ring[1] ?? ring[0])?.place ?? turn;
}

/** GitHub refuses one resource to the token. Whether that goes for the account, the other answers show. */
const isDenied = (e: unknown): e is ConnectionError =>
  e instanceof ConnectionError && e.reason === 'more_access_needed';

/** What says something about one list alone: no answer, or one that is refused, unreadable or too large. */
const isOfOneList = (e: XinuError): boolean =>
  ['timeout', 'provider_error', 'tool_failed', 'unsupported'].includes(e.code) || isDenied(e);

/**
 * A validator says nothing about a position we haven't committed. Bind it to exactly what the scheduler
 * gives back, including which watch and sign-in. Eviction or restart costs one unconditional read. No
 * response header or branch name goes into the 64 KiB shared by the watcher and the daily retry times.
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

    // The first page of every list comes before a second page of any.
    let asked = 0;
    let cut: number | undefined;
    const denied = new Map<boolean, ConnectionError>();
    for (const { kind, ...at } of ringFrom(waiting, known?.first ?? 0)) {
      const { name, id, place } = at;
      if (retry[id] !== undefined) continue;
      credentials.signal?.throwIfAborted();
      const last = prior?.[name]?.[kind];
      if (cut === undefined && limit.left() > 0) {
        asked++;
        try {
          const etag = last?.etag;
          const ms = limit.left();
          if (kind === 'reviews')
            readings.push({ ...at, kind, list: await client.reviews(credentials, name, ownerId, etag, ms) });
          else readings.push({ ...at, kind, list: await client.runs(credentials, name, kind, etag, ms) });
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
      // No time was left for this one. What is known of it still holds.
      cut ??= place;
      gaps.add(name);
      if (last) (next[name] ??= {})[kind] = last;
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
    const turn = await shareOut(
      readings.filter((r) => r.list.next && retry[r.id] === undefined),
      previous?.turn ?? 0,
      reads,
      async ({ name, id, list }, may) => {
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
      },
    );

    for (const r of readings) {
      const { name, kind } = r;
      const pages = (answers[name] ??= {});
      if (r.kind === 'reviews') pages.reviews = { ownerId, page: r.list.page };
      else pages[r.kind] = r.list.page;
      const { items, etag, more: partial } = r.list.page;
      const more = items === null ? prior?.[name]?.[kind]?.more === true : partial;
      if (more) gaps.add(name);
      (next[name] ??= {})[kind] = { etag, more };
    }
    credentials.signal?.throwIfAborted();
    const reserved = Buffer.byteLength(JSON.stringify({ position: null, retry, turn }));
    const found = githubLook(watch, previous?.position ?? null, answers, now, reserved);
    const checkpoint = { position: found.state, retry, turn };
    remember(key(checkpoint), { lists: next, ...first });
    return { ...found, state: checkpoint, gaps: [...new Set([...gaps, ...found.gaps])] };
  }
  return (
    w: Watch,
    access: GitHubAccess,
    watch: GitHubWatch,
    state: Json,
    now: number,
  ): Promise<GitHubLook> =>
    access.client.within(READ_MS, (limit) => look(limit, w, access, watch, state, now));
}
