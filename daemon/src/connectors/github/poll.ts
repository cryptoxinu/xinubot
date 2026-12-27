import type { Json } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../../errors.ts';
import type { Watch } from '../../scheduler/triggers/port.ts';
import type { GitHubFailure, GitHubPage } from './client.ts';
import type { GitHubAccess } from './source.ts';
import { type GitHubLook, type GitHubPages, type GitHubWatch, githubLook } from './watcher.ts';

const DAY_MS = 86_400_000;
const MOST_POSITIONS = 128;
type List = GitHubFailure | 'reviews';
type Last = { etag: string | null; more: boolean };
type Previous = Partial<Record<List, Last>>;
type Saved = Record<string, Previous>;
type Checkpoint = { position: Json; retry: Record<string, number> };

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
    let answered = false;
    let failure: XinuError | undefined;
    for (const [name, repo] of Object.entries(watch.repos)) {
      const before = prior?.[name];
      const id = `${watch.account}:${watch.owner.id}:${repo.id}`;
      const until = previous?.retry[id];
      if (until !== undefined && until > now) {
        retry[id] = until;
        gaps.add(name);
        continue;
      }
      const pages: GitHubPages = {};
      answers[name] = pages;
      const saved: Previous = {};
      next[name] = saved;
      for (const list of lists) {
        credentials.signal?.throwIfAborted();
        const last = before?.[list];
        try {
          let page: GitHubPage<unknown>;
          if (list === 'reviews') {
            const ownerId = watch.owner.id;
            const reviews = await client.reviews(credentials, name, ownerId, last?.etag);
            pages.reviews = { ownerId, page: reviews };
            page = reviews;
          } else {
            page = pages[list] = await client.runs(credentials, name, list, last?.etag);
          }
          answered = true;
          const more = page.items === null ? last?.more === true : page.more;
          if (more) gaps.add(name);
          saved[list] = { etag: page.etag, more };
        } catch (error) {
          // Leave an unanswered list out. An empty list would withdraw every request on it.
          if (!(error instanceof XinuError)) throw error;
          gaps.add(name);
          if (error.code === 'not_found') {
            retry[id] = now + DAY_MS;
            break;
          }
          // Authentication, throttling and cancellation apply to the whole account.
          if (!['timeout', 'provider_error', 'tool_failed'].includes(error.code)) throw error;
          failure = error;
        }
      }
    }
    if (!answered && failure && !Object.keys(retry).length) throw failure;
    credentials.signal?.throwIfAborted();
    const reserved = Buffer.byteLength(JSON.stringify({ position: null, retry }));
    const found = githubLook(watch, previous?.position ?? null, answers, now, reserved);
    const checkpoint = { position: found.state, retry };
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
