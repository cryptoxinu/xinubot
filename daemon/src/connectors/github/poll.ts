import type { Json } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../../errors.ts';
import type { Watch } from '../../scheduler/triggers/port.ts';
import type { GitHubFailure, GitHubList, GitHubReview, GitHubRun } from './client.ts';
import type { GitHubAccess } from './source.ts';
import { type GitHubLook, type GitHubPages, type GitHubWatch, githubLook } from './watcher.ts';

const DAY_MS = 86_400_000;
const MOST_POSITIONS = 128;
/** Of one look, over all its lists. */
const MOST_READS = 60;
type List = GitHubFailure | 'reviews';
type Last = { etag: string | null; more: boolean };
type Previous = Partial<Record<List, Last>>;
type Saved = Record<string, Previous>;
/** `turn` is the place, among all lists of the watch, of the one that goes on first in the next look. */
type Checkpoint = { position: Json; retry: Record<string, number>; turn?: number };
/** A list whose first page was read. */
type Reading = { name: string; id: string; place: number } & (
  | { kind: GitHubFailure; list: GitHubList<GitHubRun> }
  | { kind: 'reviews'; list: GitHubList<GitHubReview> }
);

/**
 * Give each partial list one page before any gets a second, beginning where the last look left off.
 * Returns where the next look begins, so that a list that was not reached, or not seen through for want
 * of reads, comes first then.
 */
async function shareOut(
  partial: readonly Reading[],
  turn: number,
  left: number,
  read: (r: Reading, reads: { left: number }) => Promise<{ through: boolean; again: boolean }>,
): Promise<number> {
  if (!partial.length || left <= 0) return turn;
  const first = Math.max(
    0,
    partial.findIndex((r) => r.place >= turn),
  );
  const ring = [...partial.slice(first), ...partial.slice(0, first)];
  const reads = { left };
  let through = 0;
  for (let queue = ring; queue.length && reads.left > 0; ) {
    const again: Reading[] = [];
    for (const r of queue) {
      if (reads.left <= 0) break;
      const did = await read(r, reads);
      if (queue === ring && did.through) through++;
      if (did.again) again.push(r);
    }
    queue = again;
  }
  // When every list had its turn, still let another one begin: the later rounds may not reach them all.
  return ring[through % ring.length || 1 % ring.length]?.place ?? turn;
}

/**
 * A validator says nothing about a position we haven't committed. Bind it to exactly what the scheduler
 * gives back, including which watch and sign-in. Eviction or restart costs one unconditional read. No
 * response header or branch name goes into the 64 KiB shared by the watcher and the daily retry times.
 */
export function githubPoll() {
  const cache = new Map<string, Saved>();
  return async (
    w: Watch,
    access: GitHubAccess,
    watch: GitHubWatch,
    state: Json,
    now: number,
  ): Promise<GitHubLook> => {
    const key = (position: Json) => sha256Hex(JSON.stringify([w.bot, w.slug, w.member, watch, position]));
    const prior = cache.get(key(state));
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
        retry[id] = now + DAY_MS;
        return;
      }
      // Authentication, throttling and cancellation apply to the whole account.
      if (!['timeout', 'provider_error', 'tool_failed'].includes(error.code)) throw error;
      failure = error;
    };

    // The first page of every list comes before a second page of any.
    let asked = 0;
    for (const [i, [name, repo]] of Object.entries(watch.repos).entries()) {
      const id = `${watch.account}:${ownerId}:${repo.id}`;
      const until = previous?.retry[id];
      if (until !== undefined && until > now) {
        retry[id] = until;
        gaps.add(name);
        continue;
      }
      for (const [j, kind] of lists.entries()) {
        credentials.signal?.throwIfAborted();
        const etag = prior?.[name]?.[kind]?.etag;
        const at = { name, id, place: i * lists.length + j };
        asked++;
        try {
          if (kind === 'reviews')
            readings.push({ ...at, kind, list: await client.reviews(credentials, name, ownerId, etag) });
          else readings.push({ ...at, kind, list: await client.runs(credentials, name, kind, etag) });
        } catch (error) {
          // Leave an unanswered list out. An empty list would withdraw every request on it.
          failed(error, name, id);
          if (retry[id] !== undefined) break;
        }
      }
    }

    const turn = await shareOut(
      readings.filter((r) => r.list.next && retry[r.id] === undefined),
      previous?.turn ?? 0,
      MOST_READS - asked,
      async ({ name, id, list }, reads) => {
        if (retry[id] !== undefined) return { through: true, again: false };
        credentials.signal?.throwIfAborted();
        try {
          const through = await list.goOn(reads);
          return { through, again: list.next };
        } catch (error) {
          // The pages before this one still count. The list stays partial.
          failed(error, name, id);
          return { through: true, again: false };
        }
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
    if (!readings.length && failure && !Object.keys(retry).length) throw failure;
    credentials.signal?.throwIfAborted();
    const reserved = Buffer.byteLength(JSON.stringify({ position: null, retry, turn }));
    const found = githubLook(watch, previous?.position ?? null, answers, now, reserved);
    const checkpoint = { position: found.state, retry, turn };
    const position = key(checkpoint);
    cache.delete(position);
    cache.set(position, next);
    if (cache.size > MOST_POSITIONS) {
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
    return { ...found, state: checkpoint, gaps: [...new Set([...gaps, ...found.gaps])] };
  };
}
