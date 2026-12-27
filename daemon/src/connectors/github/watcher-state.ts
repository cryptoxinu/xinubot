import type { GitHubFailure } from './client.ts';

const MOST_BYTES = 64 * 1024;
const SUMMARY_BYTES = 512;
const SATURATED = 255;

// The count is the attempt or the request generation. A negative count is a
// withdrawal, zero a PR seen without a request. The fourth field binds the key.
export type Mark = [id: number, n: number, seen: number, previous: number | null];
export type List = GitHubFailure | 'reviews';
type Kind = 'runs' | 'asks';
type Times = Partial<Record<List, number>> & { incomplete: List[] };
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
  for (const [, , , values] of result.values()) {
    values.sort((a, b) => a - b);
    let last = 0;
    for (const [i, id] of values.entries()) {
      values[i] = id - last;
      last = id;
    }
  }
  return [...result.values()];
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

// One bit per review slot, one maximum attempt per run slot.
function reviewBit(id: number): number {
  return 1 << (Math.floor(id / SUMMARY_BYTES) % 8);
}

export function forgotten(place: Place, kind: Kind, id: number): number {
  const summary = place.lost[kind];
  if (!summary) return 0;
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

/**
 * If even the compact form overflows, retain conservative evidence for dropped
 * IDs. A collision can hide a first sighting or retry, never replay one. Report
 * that loss on every look while the summary is in use.
 */
export function bound(state: State, reserved: number): void {
  let excess = Buffer.byteLength(JSON.stringify(state)) + reserved - MOST_BYTES;
  if (excess <= 0) return;
  const all = Object.values(state.places).flatMap((place) =>
    (['runs', 'asks'] as const).flatMap((kind) => place[kind].map((group) => ({ place, kind, group }))),
  );
  all.sort((a, b) => a.group[1] - b.group[1]);
  const dropped = new Set<Group>();
  for (const { place, kind, group } of all) {
    if (excess <= 0) break;
    const [n, seen, , deltas] = group;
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
  if (excess > 0 && Buffer.byteLength(JSON.stringify(state)) + reserved > MOST_BYTES)
    throw new RangeError('GitHub watcher has no room for its checkpoint');
}
