import type { Json, Labels } from '@xinu/proto';
import type { FoundFiring, Look } from '../../scheduler/triggers/port.ts';
import type { GitHubFailure, GitHubPage, GitHubReview, GitHubRun } from './client.ts';
import {
  ageless,
  begun,
  bound,
  expire,
  forgotten,
  marks,
  mostOpen,
  restore,
  save,
  wasLongBehind,
  type List,
  type Mark,
  type Open,
  type Place,
  type State,
} from './watcher-state.ts';

type ReviewPage = GitHubPage<GitHubReview>;

const KEEP_MS = 30 * 86_400_000;

/** The repositories of the signed sheet, with the metadata read for each one. */
export interface GitHubWatch {
  account: string;
  space: string;
  owner: { id: number };
  repos: Readonly<Record<string, { id: number; defaultBranch: string }>>;
  what: readonly ('check_failed' | 'review_asked')[];
  /** Also failed checks of others outside the default branch. Never those of a fork. */
  everyonesChecks?: true;
  /**
   * Of a look: the requests whose marks outlive an eviction and their month. As text a map is always the same, so
   * it changes nothing that a validator is bound to.
   */
  open?: Open;
}

/** One answer per list, by signed repository name. An omitted list did not answer. */
export type GitHubPages = Partial<Record<GitHubFailure, GitHubPage<GitHubRun>>> & {
  /** The client selects only open requests for this individual reviewer. */
  reviews?: { ownerId: number; page: ReviewPage };
};

export interface GitHubLook extends Look {
  /** Repository names for code to report, never firings. */
  outside: string[];
  /** Repositories with requests that found no room. They wait on the list at GitHub, so it has to be read again. */
  deferred: string[];
  /** Repositories of which this look did not see everything, or that forgot something. */
  gaps: string[];
  /** Of these, what does not pass by itself in one of the next looks. */
  behind: string[];
  unsure: string[];
  lost: string[];
}

type Saved = State['places'][string];

/** Returns whether this is the first look at the list. */
function observe(place: Place, list: List, now: number): boolean {
  const first = place[list] === undefined;
  if (first) place.began[list] = now;
  place[list] = now;
  return first;
}

/** Everything on a whole list now has a mark, so from here on an unseen item is new. */
function settle(place: Place, list: List, more: boolean): void {
  if (!more) delete place.began[list];
}

/** NaN when the provider gave no creation time. */
function createdAt(item: { id: number; createdAt?: string }): number {
  return Date.parse(item.createdAt ?? '');
}

function recent(
  was: Saved | undefined,
  now: number,
  pages: GitHubPages,
  owner: number,
  open: ReadonlySet<number>,
): Place {
  const since = now - KEEP_MS;
  // A long succession of 304s still confirms what stood on the last page. Renew
  // those marks before expiry so the next change isn't mistaken for a first look.
  const confirmed = new Set<number>();
  function last(at: number | undefined, unchanged: boolean): number | undefined {
    if (at === undefined || at >= now - KEEP_MS / 2) return at;
    if (!unchanged) return at < since ? undefined : at;
    confirmed.add(at);
    return now;
  }
  const failure = last(was?.failure, pages.failure?.items === null);
  const timedOut = last(was?.timed_out, pages.timed_out?.items === null);
  const gone: Pick<Place, 'expired'> = was?.expired ? { expired: was.expired } : {};
  function keep(kind: 'runs' | 'asks'): Mark[] {
    const kept: Mark[] = [];
    for (const mark of marks(was?.[kind])) {
      if (confirmed.has(mark[2])) mark[2] = now;
      if (mark[2] >= since || (kind === 'asks' && open.has(mark[0]))) kept.push(mark);
      // A pull last seen without a request has nothing to repeat.
      else if (kind === 'runs' || mark[1] > 0) expire(gone, kind, mark[2]);
    }
    return kept;
  }
  const lost: Place['lost'] = {};
  function keepSummary(kind: 'runs' | 'asks'): void {
    const summary = restore(was, kind);
    if (!summary) return;
    if (confirmed.has(summary.at)) summary.at = now;
    if (summary.at >= since) lost[kind] = summary;
    else expire(gone, kind, summary.at);
  }
  const runs = keep('runs');
  keepSummary('runs');
  confirmed.clear();
  const reviews = last(was?.reviews, pages.reviews?.ownerId === owner && pages.reviews.page.items === null);
  keepSummary('asks');
  const times = {
    ...(failure === undefined ? {} : { failure }),
    ...(timedOut === undefined ? {} : { timed_out: timedOut }),
    ...(reviews === undefined ? {} : { reviews }),
  };
  const asks = keep('asks');
  const began: Place['began'] = {};
  for (const list of ['failure', 'timed_out', 'reviews'] as const) {
    const at = times[list] === undefined ? undefined : begun(was, list);
    if (at !== undefined) began[list] = at;
  }
  const unsure = was?.unsure !== undefined && was.unsure >= since ? { unsure: was.unsure } : {};
  const behind = was?.behind ? { behind: was.behind } : {};
  return { ...times, ...gone, ...unsure, ...behind, runs, asks, began, lost };
}

interface Here {
  name: string;
  repo: { id: number; defaultBranch: string };
  owner: number;
  isEveryones: boolean;
  labels: Labels;
  prefix: string;
  now: number;
  place: Place;
  firings: FoundFiring[];
  /** The requests that are open, with those that this look fires. */
  open: Set<number>;
  mostOpen: number;
  /** Those for which there is no room now. */
  deferred: Set<number>;
}

function checks(h: Here, pages: GitHubPages): boolean {
  const { name, repo, owner, place, now } = h;
  const seen = new Map(place.runs.map((m) => [m[0], m]));
  const known = new Set(seen.keys());
  let gap = false;
  for (const status of ['failure', 'timed_out'] as const) {
    const page = pages[status];
    if (!page || page.items === null) continue;
    if (page.more) gap = true;
    const first = observe(place, status, now);
    for (const item of page.items) {
      const { id, attempt, headRepoId, actorId, branch } = item;
      if (headRepoId !== repo.id) continue;
      if (!h.isEveryones && actorId !== owner && branch !== repo.defaultBranch) continue;
      const prior = seen.get(id)?.[1] ?? 0;
      // The summary may answer for another run. Its count must not become this run's own.
      seen.set(id, [id, Math.max(attempt, prior), now, null]);
      if (attempt <= prior) continue;
      // A higher attempt of a run from a committed look is new even on
      // the first successful read of the other status.
      if (!known.has(id)) {
        const created = createdAt(item);
        if (first || attempt <= forgotten(place, 'runs', id, created)) continue;
        if (ageless(place, status, 'runs', created)) {
          place.unsure = now;
          continue;
        }
      }
      h.firings.push({
        key: `${h.prefix}:run:${id}:${attempt}`,
        event: { what: 'check_failed', repo: name, id, attempt, status },
        labels: h.labels,
      });
    }
    settle(place, status, page.more);
  }
  place.runs = [...seen.values()];
  return gap;
}

function reviews(h: Here, page: ReviewPage, outside: string[]): void {
  const { name, place, now } = h;
  if (page.items === null) return;
  const previous = place.reviews;
  const first = observe(place, 'reviews', now);
  const seen = new Map(place.asks.map((m) => [m[0], m]));
  const asked = new Map<number, GitHubReview>();
  for (const item of page.items) {
    // If copies disagree, an outside contributor cannot start work.
    if (!asked.has(item.id) || !item.insider) asked.set(item.id, item);
  }
  // Even a complete list of open PRs says nothing about an absent PR's
  // reviewers. Only an explicit observation can withdraw a request.
  for (const id of page.notRequested ?? []) {
    if (asked.has(id)) continue;
    const last = seen.get(id)?.[1] ?? 0;
    seen.set(id, [id, last > 0 ? -last : last, now, null]);
  }
  // The older ones first, so that none waits for ever behind those that come after it.
  for (const [id, item] of [...asked].sort(([a], [b]) => a - b)) {
    const { number, insider } = item;
    const prior = seen.get(id);
    const last = prior?.[1] ?? 0;
    if (prior && last > 0) {
      prior[2] = now;
      continue;
    }
    const n = 1 - last;
    let quiet = false;
    if (!prior) {
      const created = createdAt(item);
      quiet = first || forgotten(place, 'asks', id, created) > 0;
      if (!quiet && ageless(place, 'reviews', 'asks', created)) {
        quiet = true;
        place.unsure = now;
      }
    }
    // A withdrawal that outlived a new arming was seen, though this list was not read since: this request is new.
    const since = previous ?? prior?.[2];
    if (since !== undefined && !quiet && insider && h.open.size >= h.mostOpen) {
      // As if it had not been asked for yet: a later look finds it on the list, as new as it is now.
      seen.set(id, [id, last, now, null]);
      h.deferred.add(id);
      continue;
    }
    seen.set(id, [id, n, now, quiet ? null : (since ?? null)]);
    if (since === undefined || quiet) continue;
    if (!insider) {
      if (!outside.includes(name)) outside.push(name);
      continue;
    }
    h.open.add(id);
    h.firings.push({
      // The previous observation is stable across retries, even when a very
      // old withdrawal has expired and its request count has started over.
      key: `${h.prefix}:review:${id}:${number}:${n}:${since}`,
      event: { what: 'review_asked', repo: name, id, number, request: n },
      labels: h.labels,
    });
  }
  place.asks = [...seen.values()];
  settle(place, 'reviews', page.more);
}

/**
 * A firing can reach the scheduler before the final batch commits its position. `unbound`: the pull is on
 * request, but its mark was made anew without a firing. Its count began again as well, so neither says whether
 * this is the request that fired. The marks of open firings are kept, so only an overflow of them leads here.
 */
export function githubReviewStatus(
  position: Json,
  account: string,
  owner: number,
  repo: number,
  id: number,
  request: number,
  previous: number,
): 'current' | 'stale' | 'unknown' | 'unbound' {
  const state = position as State | null;
  if (state?.account !== account || state.owner !== owner) return 'unknown';
  const place = state.places[repo];
  const mark = marks(place?.asks).find(([other]) => other === id);
  if (!mark) return 'unknown';
  const [, n, , generation] = mark;
  if (n === request && generation === previous) return 'current';
  // After a new arming the list has no time until it is read again. What its marks say was seen before that.
  const read = place?.reviews ?? previous;
  if (read < previous || (read === previous && n <= 0 && 1 - n === request)) return 'unknown';
  if (n > 0 && generation === null) return 'unbound';
  return 'stale';
}

/**
 * What a new arming keeps of the position before it: which requests the firings are of that wait or run, and whether
 * they were taken back. All else begins anew. Null: nothing.
 */
export function githubCarry(
  position: Json,
  { account, owner, repos }: Pick<GitHubWatch, 'account' | 'owner' | 'repos'>,
  open: Open,
): State | null {
  const before = position as State | null;
  if (before?.account !== account || before.owner !== owner.id) return null;
  const places: State['places'] = {};
  for (const { id } of Object.values(repos)) {
    const asks = [...marks(before.places[id]?.asks)].filter(([pull]) => open.get(id)?.has(pull));
    if (asks.length > 0) places[id] = save({ runs: [], asks, began: {}, lost: {} });
  }
  return Object.keys(places).length > 0 ? { account, owner: owner.id, places } : null;
}

/** The caller gives this state and its firings to L19b together. No provider text or etag crosses that boundary. */
export function githubLook(
  watch: GitHubWatch,
  previous: Json,
  answers: Readonly<Record<string, GitHubPages>>,
  now: number,
  reservedBytes = 0,
): GitHubLook {
  const { account, owner, space, repos, what } = watch;
  const prior = previous as State | null;
  const was: State['places'] = prior?.account === account && prior.owner === owner.id ? prior.places : {};
  const state: State = { account, owner: owner.id, places: {} };
  const labels: Labels = { spaces: [space], private: true, untrusted: true, privateSources: [account] };
  const firings: FoundFiring[] = [];
  const outside: string[] = [];
  const gaps = new Set<string>();
  const due: List[] = [];
  if (what.includes('check_failed')) due.push('failure', 'timed_out');
  if (what.includes('review_asked')) due.push('reviews');
  const open = new Map<number, Set<number>>();
  const deferred = new Map<number, Set<number>>();
  const behind: string[] = [];
  for (const [name, repo] of Object.entries(repos)) {
    if (state.places[repo.id]) continue;
    const pages: GitHubPages = answers[name] ?? {};
    const pulls = new Set(watch.open?.get(repo.id));
    open.set(repo.id, pulls);
    const place = recent(was[repo.id], now, pages, owner.id, pulls);
    const prefix = `github:${account}:${owner.id}:${repo.id}`;
    const isEveryones = watch.everyonesChecks === true;
    const here = {
      name,
      repo,
      owner: owner.id,
      isEveryones,
      labels,
      prefix,
      now,
      place,
      firings,
      open: pulls,
      mostOpen: mostOpen(Object.keys(repos).length),
      deferred: new Set<number>(),
    };
    if (what.includes('check_failed') && checks(here, pages)) gaps.add(name);
    const requests = pages.reviews;
    if (what.includes('review_asked') && requests?.ownerId === owner.id) {
      if (requests.page.items !== null && requests.page.more) gaps.add(name);
      reviews(here, requests.page, outside);
    }
    const read = { ...pages, reviews: requests?.ownerId === owner.id ? requests.page : undefined };
    const whole = new Set(due.filter((list) => read[list]?.more === false));
    if (wasLongBehind(place, due, whole, now)) behind.push(name);
    if (here.deferred.size > 0) deferred.set(repo.id, here.deferred);
    state.places[repo.id] = save(place);
  }
  bound(state, reservedBytes, open, deferred);
  const unsure: string[] = [];
  const lost: string[] = [];
  for (const [name, repo] of Object.entries(repos)) {
    const place = state.places[repo.id];
    if (!place) continue;
    if (place.lost.runs || place.lost.asks) lost.push(name);
    if (place.unsure !== undefined) unsure.push(name);
    if (Object.keys(place.began).length || lost.includes(name) || unsure.includes(name)) gaps.add(name);
  }
  const waiting = Object.keys(repos).filter((name) => deferred.has(repos[name]?.id ?? 0));
  return { state, firings, outside, deferred: waiting, gaps: [...gaps], behind, unsure, lost };
}
