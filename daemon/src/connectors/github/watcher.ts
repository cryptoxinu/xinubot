import type { Json, Labels } from '@xinu/proto';
import type { FoundFiring, Look } from '../../scheduler/triggers/port.ts';
import type { GitHubFailure, GitHubPage, GitHubReview, GitHubRun } from './client.ts';

const KEEP_MS = 30 * 86_400_000;
const MOST_BYTES = 64 * 1024;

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
  reviews?: { ownerId: number; page: GitHubPage<GitHubReview> };
};

export interface GitHubLook extends Look {
  /** Repository names for code to report, never firings. */
  outside: string[];
  gaps: string[];
}

// An attempt for a run. For a review, its request count, negative once withdrawn.
type Mark = [id: number, n: number, seen: number];
type Place = {
  failure?: number;
  timed_out?: number;
  reviews?: number;
  runs: Mark[];
  asks: Mark[];
  // When the watch is full, a forgotten id must not look like a new one on every poll.
  runsThrough: number;
  asksThrough: number;
};
type State = { account: string; owner: number; places: Record<string, Place> };

function recent(was: Place | undefined, now: number, pages: GitHubPages | undefined, owner: number): Place {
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
  const failure = last(was?.failure, pages?.failure?.items === null);
  const timedOut = last(was?.timed_out, pages?.timed_out?.items === null);
  const keep = (marks: Mark[] = []): Mark[] =>
    marks
      .filter(([, , at]) => at >= since || confirmed.has(at))
      .map((m): Mark => (confirmed.has(m[2]) && m[1] > 0 ? [m[0], m[1], now] : m));
  const runs = keep(was?.runs);
  confirmed.clear();
  const reviews = last(was?.reviews, pages?.reviews?.ownerId === owner && pages.reviews.page.items === null);
  return {
    ...(failure === undefined ? {} : { failure }),
    ...(timedOut === undefined ? {} : { timed_out: timedOut }),
    ...(reviews === undefined ? {} : { reviews }),
    runs,
    asks: keep(was?.asks),
    runsThrough: failure === undefined && timedOut === undefined ? 0 : (was?.runsThrough ?? 0),
    asksThrough: reviews === undefined ? 0 : (was?.asksThrough ?? 0),
  };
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
  let gap = false;
  for (const status of ['failure', 'timed_out'] as const) {
    const page = pages[status];
    if (!page || page.items === null) continue;
    if (page.more) gap = true;
    const first = place[status] === undefined;
    place[status] = now;
    for (const { id, attempt, headRepoId, actorId, branch } of page.items) {
      if (headRepoId !== repo.id || (actorId !== owner && branch !== repo.defaultBranch)) continue;
      const prior = seen.get(id);
      seen.set(id, [id, Math.max(attempt, prior?.[1] ?? 0), now]);
      if (first || (prior ? attempt <= prior[1] : id <= place.runsThrough)) continue;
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

function reviews(h: Here, page: GitHubPage<GitHubReview>, outside: string[]): void {
  const { name, place, now } = h;
  if (page.items === null) return;
  const seen = new Map(place.asks.map((m) => [m[0], m]));
  const asked = new Map<number, GitHubReview>();
  for (const item of page.items) {
    // If copies disagree, an outside contributor cannot start work.
    if (!asked.has(item.id) || !item.insider) asked.set(item.id, item);
  }
  for (const [id, { number, insider }] of asked) {
    const prior = seen.get(id);
    const last = prior?.[1] ?? 0;
    const n = last > 0 ? last : 1 - last;
    seen.set(id, [id, n, now]);
    if (place.reviews === undefined || last > 0 || (!prior && id <= place.asksThrough)) continue;
    if (!insider) {
      if (!outside.includes(name)) outside.push(name);
      continue;
    }
    h.firings.push({
      // The previous observation is stable across retries, even when a very
      // old withdrawal has expired and its request count has started over.
      key: `${h.prefix}:review:${id}:${number}:${n}:${place.reviews}`,
      event: { what: 'review_asked', repo: name, id, number, request: n },
      labels: h.labels,
    });
  }
  // A page ending early proves nothing about a missing request.
  if (!page.more) {
    for (const [id, [, n]] of seen) if (n > 0 && !asked.has(id)) seen.set(id, [id, -n, now]);
    place.asksThrough = 0;
  }
  place.asks = [...seen.values()];
  place.reviews = now;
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
    const pages = answers[name];
    const place = recent(was[repo.id], now, pages, owner.id);
    state.places[repo.id] = place;
    if (!pages) continue;
    const prefix = `github:${account}:${owner.id}:${repo.id}`;
    const here = { name, repo, owner: owner.id, labels, prefix, now, place, firings };
    if (what.includes('check_failed') && checks(here, pages)) gaps.add(name);
    const requests = pages.reviews;
    if (what.includes('review_asked') && requests?.ownerId === owner.id) {
      if (requests.page.items !== null && requests.page.more) gaps.add(name);
      reviews(here, requests.page, outside);
    }
  }
  bound(state, repos, gaps, reservedBytes);
  return { state, firings, outside, gaps: [...gaps] };
}

/** Drop the oldest marks first. Leave room for both numeric cutoffs of each repository to grow. */
function bound(state: State, repos: GitHubWatch['repos'], gaps: Set<string>, reservedBytes: number): void {
  let excess = Buffer.byteLength(JSON.stringify(state)) + reservedBytes - MOST_BYTES;
  if (excess <= 0) return;
  const byId = new Map(Object.entries(repos).map(([name, { id }]) => [id, name]));
  const all = [...byId].flatMap(([id, name]) => {
    const place = state.places[id];
    if (!place) return [];
    excess += 32;
    return (['runs', 'asks'] as const).flatMap((kind) =>
      place[kind].map((mark) => ({ name, place, kind, mark })),
    );
  });
  all.sort((a, b) => a.mark[2] - b.mark[2] || a.mark[0] - b.mark[0]);
  const dropped = new Set<Mark>();
  for (const { name, place, kind, mark } of all) {
    if (excess <= 0) break;
    const field = kind === 'runs' ? 'runsThrough' : 'asksThrough';
    place[field] = Math.max(place[field], mark[0]);
    dropped.add(mark);
    gaps.add(name);
    excess -= JSON.stringify(mark).length;
  }
  for (const place of Object.values(state.places)) {
    place.runs = place.runs.filter((m) => !dropped.has(m));
    place.asks = place.asks.filter((m) => !dropped.has(m));
  }
}
