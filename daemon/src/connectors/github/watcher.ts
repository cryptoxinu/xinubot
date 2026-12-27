import type { Json, Labels } from '@xinu/proto';
import type { FoundFiring, Look } from '../../scheduler/triggers/port.ts';
import type { GitHubFailure, GitHubPage, GitHubReview, GitHubRun } from './client.ts';
import {
  bound,
  forgotten,
  marks,
  restore,
  save,
  type List,
  type Mark,
  type Place,
  type State,
} from './watcher-state.ts';

type ReviewPage = GitHubPage<GitHubReview> & { notRequested?: readonly number[] };

const KEEP_MS = 30 * 86_400_000;

/** The repositories of the signed sheet, with the metadata read for each one. */
export interface GitHubWatch {
  account: string;
  space: string;
  owner: { id: number };
  repos: Readonly<Record<string, { id: number; defaultBranch: string }>>;
  what: readonly ('check_failed' | 'review_asked')[];
}

/** One answer per list, by signed repository name. An omitted list did not answer. */
export type GitHubPages = Partial<Record<GitHubFailure, GitHubPage<GitHubRun>>> & {
  /** The client selects only open requests for this individual reviewer. */
  reviews?: { ownerId: number; page: ReviewPage };
};

export interface GitHubLook extends Look {
  /** Repository names for code to report, never firings. */
  outside: string[];
  gaps: string[];
}

type Saved = State['places'][string];

function observe(place: Place, list: List, now: number, more: boolean): boolean {
  const first = place[list] === undefined || place.incomplete.includes(list);
  place[list] = now;
  if (first) {
    place.incomplete = place.incomplete.filter((other) => other !== list);
    if (more) place.incomplete.push(list);
  }
  return first;
}

function recent(was: Saved | undefined, now: number, pages: GitHubPages, owner: number): Place {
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
  function keep(kind: 'runs' | 'asks'): Mark[] {
    const kept: Mark[] = [];
    for (const mark of marks(was?.[kind])) {
      if (confirmed.has(mark[2])) mark[2] = now;
      if (mark[2] >= since) kept.push(mark);
    }
    return kept;
  }
  const lost: Place['lost'] = {};
  function keepSummary(kind: 'runs' | 'asks'): void {
    const summary = restore(was, kind);
    if (!summary) return;
    if (confirmed.has(summary.at)) summary.at = now;
    if (summary.at >= since) lost[kind] = summary;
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
  const incomplete = (was?.incomplete ?? []).filter((list) => times[list] !== undefined);
  return { ...times, runs, asks: keep('asks'), incomplete, lost };
}

interface Here {
  name: string;
  repo: { id: number; defaultBranch: string };
  owner: number;
  labels: Labels;
  prefix: string;
  now: number;
  place: Place;
  firings: FoundFiring[];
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
    const first = observe(place, status, now, page.more);
    for (const { id, attempt, headRepoId, actorId, branch } of page.items) {
      if (headRepoId !== repo.id || (actorId !== owner && branch !== repo.defaultBranch)) continue;
      const prior = seen.get(id)?.[1] ?? forgotten(place, 'runs', id);
      seen.set(id, [id, Math.max(attempt, prior), now, null]);
      // A higher attempt of a run from a committed look is new even on
      // the first successful read of the other status.
      if (attempt <= prior || (first && !known.has(id))) continue;
      h.firings.push({
        key: `${h.prefix}:run:${id}:${attempt}`,
        event: { what: 'check_failed', repo: name, id, attempt, status },
        labels: h.labels,
      });
    }
  }
  place.runs = [...seen.values()];
  return gap;
}

function reviews(h: Here, page: ReviewPage, outside: string[]): void {
  const { name, place, now } = h;
  if (page.items === null) return;
  const previous = place.reviews;
  const first = observe(place, 'reviews', now, page.more);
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
  for (const [id, { number, insider }] of asked) {
    const prior = seen.get(id);
    const last = prior?.[1] ?? 0;
    if (prior && last > 0) {
      prior[2] = now;
      continue;
    }
    const n = 1 - last;
    const quiet = !prior && (first || forgotten(place, 'asks', id) > 0);
    seen.set(id, [id, n, now, quiet ? null : (previous ?? null)]);
    if (previous === undefined || quiet) continue;
    if (!insider) {
      if (!outside.includes(name)) outside.push(name);
      continue;
    }
    h.firings.push({
      // The previous observation is stable across retries, even when a very
      // old withdrawal has expired and its request count has started over.
      key: `${h.prefix}:review:${id}:${number}:${n}:${previous}`,
      event: { what: 'review_asked', repo: name, id, number, request: n },
      labels: h.labels,
    });
  }
  place.asks = [...seen.values()];
}

/** A firing can reach the scheduler before the final batch commits its position. */
export function githubReviewStatus(
  position: Json,
  account: string,
  owner: number,
  repo: number,
  id: number,
  request: number,
  previous: number,
): 'current' | 'stale' | 'unknown' {
  const state = position as State | null;
  if (state?.account !== account || state.owner !== owner) return 'unknown';
  const place = state.places[repo];
  if (place?.reviews === undefined || place.reviews < previous) return 'unknown';
  for (const [other, n, , generation] of marks(place.asks)) {
    if (other !== id) continue;
    if (n === request && generation === previous) return 'current';
    if (place.reviews === previous && n <= 0 && 1 - n === request) return 'unknown';
    if (n === request && generation === null) return 'unknown';
    return 'stale';
  }
  return 'unknown';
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
  for (const [name, repo] of Object.entries(repos)) {
    if (state.places[repo.id]) continue;
    const pages: GitHubPages = answers[name] ?? {};
    const place = recent(was[repo.id], now, pages, owner.id);
    const prefix = `github:${account}:${owner.id}:${repo.id}`;
    const here = { name, repo, owner: owner.id, labels, prefix, now, place, firings };
    if (what.includes('check_failed') && checks(here, pages)) gaps.add(name);
    const requests = pages.reviews;
    if (what.includes('review_asked') && requests?.ownerId === owner.id) {
      if (requests.page.items !== null && requests.page.more) gaps.add(name);
      reviews(here, requests.page, outside);
    }
    state.places[repo.id] = save(place);
  }
  bound(state, reservedBytes);
  for (const [name, repo] of Object.entries(repos)) {
    const place = state.places[repo.id];
    if (place && (place.lost.runs || place.lost.asks || place.incomplete.length)) gaps.add(name);
  }
  return { state, firings, outside, gaps: [...gaps] };
}
