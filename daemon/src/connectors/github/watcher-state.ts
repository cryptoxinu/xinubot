import type { Json } from '@xinu/proto';
import type { GitHubFailure } from './client.ts';

const MOST_BYTES = 64 * 1024;
const SUMMARY_BYTES = 512;
const SATURATED = 255;
/** A look may take this long, so what it saw can be this much younger than its time. */
const LOOK_MS = 60_000;

// The count is the attempt or the request generation. A negative count is a
// withdrawal, zero a PR seen without a request. The fourth field binds the key.
export type Mark = [id: number, n: number, seen: number, previous: number | null];
export type List = GitHubFailure | 'reviews';
type Kind = 'runs' | 'asks';
type Times = Partial<Record<List, number>> & {
  /** When a list that has never been whole was first read. */
  began: Partial<Record<List, number>>;
  /** The last sighting among the marks that expired. An older item may be one of them. */
  expired?: Partial<Record<Kind, number>>;
  /** Since when a list was not seen whole, for whatever reason. */
  behind?: Partial<Record<List, number>>;
  /** When an unseen item was last passed over because its age did not show whether it was new. */
  unsure?: number;
};
type Summary<T> = { at: number; buckets: T; legacyThrough?: number };
export type Place = Times & Record<Kind, Mark[]> & { lost: Partial<Record<Kind, Summary<Buffer>>> };
type Group = [n: number, seen: number, previous: number | null, deltas: number[]];
type Saved = Times & Record<Kind, Group[]> & { lost: Partial<Record<Kind, Summary<string>>> };
export type State = { account: string; owner: number; places: Record<string, Saved> };

// Share each observation's timestamp and counter. Adjacent IDs cost only their
// difference. No assumption about the order in which requests or retries arrive.
function groups(marks: Mark[]): Group[] {
  const result = new Map<string, Group>();
  for (const [id, n, at, previous] of marks) {
    const key = `${n}:${at}:${previous}`;
    let group = result.get(key);
    if (!group) {
      group = [n, at, previous, []];
      result.set(key, group);
    }
    group[3].push(id);
  }
  return [...result.values()].map(([n, at, previous, all]) => [n, at, previous, deltasOf(all)]);
}

function deltasOf(all: number[]): number[] {
  const sorted = all.toSorted((a, b) => a - b);
  return sorted.map((id, i) => id - (sorted[i - 1] ?? 0));
}

function* ids(deltas: number[]): Generator<number> {
  let id = 0;
  for (const delta of deltas) {
    id += delta;
    yield id;
  }
}

type Legacy = [id: number, count: number, seen: number];

export function* marks(saved: (Group | Legacy)[] = []): Generator<Mark> {
  for (const row of saved) {
    if (row.length === 3) {
      yield [...row, null];
      continue;
    }
    const [n, at, previous, deltas] = row;
    for (const id of ids(deltas)) yield [id, n, at, previous];
  }
}

export function restore(saved: Saved | undefined, kind: Kind): Summary<Buffer> | undefined {
  const data = saved?.lost?.[kind];
  if (data) return { ...data, buckets: Buffer.from(data.buckets, 'base64') };
  // Old cutoffs cannot identify which marks were forgotten. Until those
  // observations expire, avoid replaying them on upgrade.
  const legacy = saved as { runsThrough?: number; asksThrough?: number } | undefined;
  const legacyThrough = kind === 'runs' ? legacy?.runsThrough : legacy?.asksThrough;
  if (legacyThrough) {
    const at = kind === 'runs' ? Math.max(saved?.failure ?? 0, saved?.timed_out ?? 0) : (saved?.reviews ?? 0);
    return { at, buckets: Buffer.alloc(SUMMARY_BYTES), legacyThrough };
  }
  return undefined;
}

/** An older checkpoint has only the names of these lists, so the time of its last look has to do. */
export function begun(saved: Saved | undefined, list: List): number | undefined {
  const legacy = saved as { incomplete?: List[] } | undefined;
  if (legacy?.incomplete) return legacy.incomplete.includes(list) ? saved?.[list] : undefined;
  return saved?.began?.[list];
}

export function expire(place: Pick<Place, 'expired'>, kind: Kind, seen: number): void {
  place.expired = { ...place.expired, [kind]: Math.max(seen, place.expired?.[kind] ?? 0) };
}

/**
 * Whether an item without a mark may have been there before. Only a creation after the first look at a
 * list that was never whole, and after every expired sighting, rules that out. For a review this works
 * in one direction: nobody is asked before the pull exists, but an old pull may have a new request.
 */
export function ageless(place: Place, list: List, kind: Kind, created: number): boolean {
  const began = place.began[list];
  const expired = place.expired?.[kind];
  // An unknown creation is NaN, which is after nothing.
  return (
    (began !== undefined && !(created > began)) || (expired !== undefined && !(created > expired + LOOK_MS))
  );
}

// One bit per review slot, one maximum attempt per run slot.
function reviewBit(id: number): number {
  return 1 << (Math.floor(id / SUMMARY_BYTES) % 8);
}

export function forgotten(place: Place, kind: Kind, id: number, created: number): number {
  const summary = place.lost[kind];
  // What did not exist at the last sighting of a dropped mark only shares its slot.
  if (!summary || created > summary.at + LOOK_MS) return 0;
  if (summary.legacyThrough && id <= summary.legacyThrough) return Number.MAX_SAFE_INTEGER;
  const count = summary.buckets[id % SUMMARY_BYTES] ?? 0;
  if (kind === 'asks') return count & reviewBit(id);
  return count === SATURATED ? Number.MAX_SAFE_INTEGER : count;
}

export function save(place: Place): Saved {
  const { runs, asks, lost, ...times } = place;
  const saved: Saved = { ...times, runs: groups(runs), asks: groups(asks), lost: {} };
  for (const kind of ['runs', 'asks'] as const) {
    const data = lost[kind];
    if (data) saved.lost[kind] = { ...data, buckets: data.buckets.toString('base64') };
  }
  return saved;
}

/** By the clock, for a Mac that sleeps looks more seldom. */
const LONG_BEHIND_MS = 86_400_000;

/**
 * `whole`: the lists that were seen whole in this look, of those that are due. Whether one was behind for a day, also when
 * that has ended with this look.
 */
export function wasLongBehind(
  place: Place,
  due: readonly List[],
  whole: ReadonlySet<List>,
  now: number,
): boolean {
  const behind: Place['behind'] = {};
  let isLong = false;
  for (const list of due) {
    const since = place.behind?.[list] ?? now;
    if (now - since >= LONG_BEHIND_MS) isLong = true;
    if (!whole.has(list)) behind[list] = since;
  }
  if (Object.keys(behind).length > 0) place.behind = behind;
  else delete place.behind;
  return isLong;
}

/**
 * So many requests of one repository wait or run at the most. Their marks are never given up, and with this they all have
 * room, however many repositories were signed. What comes beyond it stays on the list at GitHub until there is room.
 */
export const mostOpen = (repos: number): number => Math.max(5, Math.floor(100 / repos));

/** What GitHub said of a request when its firing was confirmed. */
export interface Withdrawn {
  repo: number;
  id: number;
  request: number;
  /** When GitHub was asked. */
  at: number;
}
/** Without it a request that is made again before the next look would be taken for the one that was taken back. */
export function withdraw(position: Json, account: string, those: readonly Withdrawn[]): Json {
  const state = position as State | null;
  if (state?.account !== account) return position;
  const places = { ...state.places };
  for (const { repo, id, request, at } of those) {
    const place = places[repo];
    if (place === undefined) continue;
    const asks = [...marks(place.asks)].map(
      // A look that began after the question knows better.
      (mark): Mark =>
        mark[0] === id && mark[1] === request && mark[2] <= at ? [id, -request, at, null] : mark,
    );
    places[repo] = { ...place, asks: groups(asks) };
  }
  return { ...state, places };
}

/** Pull requests by repository of which a firing waits or runs. */
export type Open = ReadonlyMap<number, ReadonlySet<number>>;

/** The marks of a group that are held, apart from the others. */
function apart([n, at, previous, deltas]: Group, held: ReadonlySet<number>): Group[] {
  const all = [...ids(deltas)];
  return [all.filter((id) => !held.has(id)), all.filter((id) => held.has(id))]
    .filter((part) => part.length > 0)
    .map((part) => [n, at, previous, deltasOf(part)]);
}

/**
 * If even the compact form overflows, retain conservative evidence for dropped
 * IDs. A collision can hide a first sighting or retry of an item that is older
 * than the summary, never replay one. Report that loss on every look while the
 * summary is in use. A request that waits or runs is known by its mark alone, so those of `open` stay whatever comes.
 * Of `deferred`, which found no room, the marks go last: without one the next look can take the request for an old one.
 */
export function bound(state: State, reserved: number, open: Open, deferred: Open): void {
  const over = (): number => Buffer.byteLength(JSON.stringify(state)) + reserved - MOST_BYTES;
  if (over() <= 0) return;
  const [held, last] = [new Set<Group>(), new Set<Group>()];
  for (const [those, marked] of [
    [open, held],
    [deferred, last],
  ] as const)
    for (const [repo, place] of Object.entries(state.places)) {
      const pulls = those.get(Number(repo));
      if (!pulls) continue;
      place.asks = place.asks.flatMap((group) => (held.has(group) ? [group] : apart(group, pulls)));
      for (const group of place.asks) if (pulls.has(group[3][0] ?? 0)) marked.add(group);
    }
  let excess = over();
  const all = Object.values(state.places).flatMap((place) =>
    (['runs', 'asks'] as const).flatMap((kind) =>
      place[kind].filter((group) => !held.has(group)).map((group) => ({ place, kind, group })),
    ),
  );
  all.sort((a, b) => Number(last.has(a.group)) - Number(last.has(b.group)) || a.group[1] - b.group[1]);
  const dropped = new Set<Group>();
  for (const { place, kind, group } of all) {
    if (excess <= 0) break;
    const [n, seen, , deltas] = group;
    if (kind === 'asks' && n <= 0) {
      // No request stands here that could be replayed. Evidence would only hide the next one.
      excess -= JSON.stringify(group).length;
      dropped.add(group);
      continue;
    }
    const prior = restore(place, kind);
    const data = prior?.buckets ?? Buffer.alloc(SUMMARY_BYTES);
    for (const id of ids(deltas)) {
      const slot = id % SUMMARY_BYTES;
      const old = data[slot] ?? 0;
      data[slot] = kind === 'asks' ? old | reviewBit(id) : Math.min(SATURATED, Math.max(old, n));
    }
    const before = JSON.stringify(place.lost).length;
    place.lost[kind] = { ...prior, at: Math.max(seen, prior?.at ?? 0), buckets: data.toString('base64') };
    excess += JSON.stringify(place.lost).length - before - JSON.stringify(group).length;
    dropped.add(group);
  }
  for (const place of Object.values(state.places)) {
    place.runs = place.runs.filter((g) => !dropped.has(g));
    place.asks = place.asks.filter((g) => !dropped.has(g));
  }
  if (excess > 0 && over() > 0) throw new RangeError('GitHub watcher has no room for its checkpoint');
}
