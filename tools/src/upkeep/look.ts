import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Exception, ROOT, isMain } from '../lib.ts';
import { checkAudit, checkRelay, relayVersion, relaysAdvisories } from '../vulns.ts';
import { type Have, type Pinned, haveOf } from './have.ts';
import { type List, type Thing, isDay, readList } from './list.ts';

/** A public page, as text. It fails for every answer that is none. */
export type Ask = (url: string) => Promise<string>;

const DAY = 24 * 60 * 60_000;
/** Nothing younger is taken (SEC-137): what was put there by a thief is mostly found within days. */
const AGED_MS = 7 * DAY;
/** The pages behind our own lists are read again each month. */
const READ_MS = 31 * DAY;
const SOON_MS = 60 * DAY;
/** So long after somebody last looked at it, what is held on purpose counts as work again. */
const HELD_MS = 90 * DAY;
/** Some make many releases a day. */
const PAGES = 5;
const ROOTS = 'https://raw.githubusercontent.com/sigstore/root-signing/main/targets/trusted_root.json';
const MACHINES = 'https://raw.githubusercontent.com/actions/runner-images/main';

const dayOf = (at: number | string): string => new Date(at).toISOString().slice(0, 10);
/**
 * A day with or without its time, for every source and for our own files. One that is not in the calendar cannot be read,
 * where `Date` would take one of the next month.
 */
function timeOf(at: unknown): number {
  const isRight = typeof at === 'string' && isDay(at.slice(0, 10)) && /^(?:T[\d:.]+Z)?$/.test(at.slice(10));
  const time = isRight ? Date.parse(at) : NaN;
  if (Number.isNaN(time)) throw new Error('it says no day that can be read');
  return time;
}
const numbers = (version: string): number[] => version.split('.').map(Number);
/** The plain number in a version or a tag, such as 7.12.1 in v7.12.1. A first try for others has none. */
const plain = (version: string): string | undefined => /^[A-Za-z-]*(\d+(?:\.\d+)*)$/.exec(version)?.[1];
/** The one rule for every source: a first try such as 7.13.0-rc.1 is never named. `aged` and `newestOf` see to it. */
const full = <T extends { version: string }>(out: readonly T[]): T[] =>
  out.flatMap((one) => {
    const version = plain(one.version);
    return version === undefined ? [] : [{ ...one, version }];
  });
export function isNewer(a: string, b: string): boolean {
  const [x, y] = [numbers(a), numbers(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const difference = (x[i] ?? 0) - (y[i] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}
interface Out {
  version: string;
  /** The day. Not everybody says it. */
  at?: string;
}
const newestOf = (out: readonly Out[]): Out | undefined =>
  full(out).reduce<Out | undefined>(
    (best, one) => (best && !isNewer(one.version, best.version) ? best : one),
    undefined,
  );
/** Those that have been out for a week. A day that cannot be read is an answer in a new form, and no "nothing new". */
function aged(out: readonly { version: string; at?: unknown }[], now: number): Out[] {
  return full(out).flatMap(({ version, at }) => {
    const day = timeOf(at);
    return day <= now - AGED_MS ? [{ version, at: dayOf(day) }] : [];
  });
}

function newerThan(
  { kind, name, have }: Pick<Thing, 'kind' | 'name' | 'have'>,
  newest: Out | undefined,
): Thing[] {
  if (newest === undefined || !isNewer(newest.version, plain(have) ?? '0')) return [];
  const { version, at } = newest;
  return [{ kind, name, have, newest: version, ...(at === undefined ? {} : { on: at }) }];
}

interface Release {
  tag_name: string;
  published_at: string;
  draft: boolean;
  prerelease: boolean;
}
/** `unmarked`: the day of a release that shows that the entry of a maker who marks each of theirs is out of date. */
interface Released {
  newest: Out | undefined;
  unmarked?: string;
}
/**
 * The newest full one. What its maker calls a draft or a first try is never named, also when there is nothing else. Only
 * where our entry says that its maker marks each of them so does the mark say nothing, until one comes without it.
 */
async function released(
  ask: Ask,
  { repository, allMarkedFirstTry: seen }: Pinned,
  now: number,
): Promise<Released> {
  const [unmarked, marked]: [Out[], Out[]] = [[], []];
  const since = seen === undefined ? undefined : timeOf(seen);
  let shows: string | undefined;
  for (let page = 1; page <= PAGES; page += 1) {
    const url = `https://api.github.com/repos/${repository}/releases?per_page=100&page=${page}`;
    const releases = JSON.parse(await ask(url)) as Release[];
    const of = (isMarked: boolean): Release[] =>
      releases.filter(({ draft, prerelease }) => draft === false && prerelease === isMarked);
    const old = (some: Release[]): Out[] =>
      aged(
        some.map(({ tag_name: version, published_at: at }) => ({ version, at })),
        now,
      );
    unmarked.push(...old(of(false)));
    if (since === undefined) {
      if (unmarked.length > 0) return { newest: newestOf(unmarked) };
    } else {
      marked.push(...old(of(true)));
      // Those from before that day were known when the entry was written.
      shows ??= of(false).find((r) => timeOf(r.published_at) >= since)?.published_at;
    }
    if (releases.length < 100) break;
  }
  if (shows !== undefined) return { newest: newestOf(unmarked), unmarked: shows };
  if (marked.length > 0) return { newest: newestOf(marked) };
  throw new Error('it has no full release that has been out for a week');
}

async function onNpm(ask: Ask, name: string, now: number): Promise<Out | undefined> {
  const { time } = JSON.parse(await ask(`https://registry.npmjs.org/${name.replace('/', '%2f')}`)) as {
    time: Record<string, unknown>;
  };
  const its = full(Object.entries(time).map(([version, at]) => ({ version, at })));
  if (its.length === 0) throw new Error('it names no full version');
  return newestOf(aged(its, now));
}

interface NodeRelease {
  version: string;
  date: string;
  security: boolean;
}
async function node(ask: Ask, have: string, now: number): Promise<Thing[]> {
  const [major = ''] = have.split('.');
  const all = JSON.parse(await ask('https://nodejs.org/dist/index.json')) as NodeRelease[];
  const its = full(all.map(({ version, date, security }) => ({ version, at: date, security }))).filter(
    ({ version }) => version.split('.')[0] === major,
  );
  if (its.length === 0) throw new Error('it has no release of ours');
  const isFaulty = its.some((r) => r.security && isNewer(r.version, have));
  return [
    ...(isFaulty ? [{ kind: 'fault' as const, name: 'node', have }] : []),
    ...newerThan({ kind: 'node', name: 'node', have }, newestOf(aged(its, now))),
  ];
}

/** The machines of GitHub, by the names that a job can ask for. Since when each is there nobody says. */
async function machines(ask: Ask, { systems, xcode }: Have): Promise<Thing[]> {
  const page = await ask(`${MACHINES}/README.md`);
  const names = [...page.matchAll(/`((?:ubuntu|macos|xcode)-\d+(?:\.\d+)?)`/g)].map(([, name = '']) => name);
  if (names.length === 0) throw new Error('it names no machine');
  const found = systems.flatMap((have): Thing[] => {
    const [family = '', number = ''] = have.split('-');
    if (!names.includes(have)) return [{ kind: 'gone', name: have, have: number }];
    const newest = newestOf(
      names.filter((n) => n.startsWith(`${family}-`)).map((n) => ({ version: n.slice(family.length + 1) })),
    );
    return newerThan({ kind: 'system', name: family, have: number }, newest);
  });
  const mac = systems.find((s) => s.startsWith('xcode-'));
  if (mac === undefined) return found;
  const its = await ask(`${MACHINES}/images/macos/${mac}-arm64-Readme.md`);
  const versions = [...its.matchAll(/Xcode_(\d+(?:\.\d+)+)\.app/g)].map(([, version = '']) => ({ version }));
  if (versions.length === 0) throw new Error('it names no Xcode');
  return [...found, ...newerThan({ kind: 'system', name: 'Xcode', have: xcode }, newestOf(versions))];
}

/** The keys and certificates of such a file, whatever their order. */
function keysIn(roots: unknown): string {
  const keys = new Set<string>();
  const walk = (v: unknown): void => {
    if (typeof v !== 'object' || v === null) return;
    for (const [name, inner] of Object.entries(v)) {
      if (name === 'rawBytes' && typeof inner === 'string') keys.add(inner);
      else walk(inner);
    }
  };
  walk(roots);
  return [...keys].sort().join('\n');
}
async function roots(ask: Ask, ours: unknown): Promise<Thing[]> {
  const theirs = keysIn(JSON.parse(await ask(ROOTS)));
  if (theirs === '') throw new Error('it holds no key');
  return theirs === keysIn(ours) ? [] : [{ kind: 'roots', name: 'sigstore', have: 'other' }];
}

/** Compares what we have with what is out. Where nobody answers, the rest is told all the same. */
export async function lookAround(o: {
  have: Have;
  ask: Ask;
  /** The names and versions with a published fault. */
  faults: () => Promise<{ name: string; have: string }[]>;
  now: number;
}): Promise<List> {
  const { have, ask, now } = o;
  const faults = o.faults();
  /** Until when it is held on purpose. A fault in the version that we have ends that too, where one is published. */
  const heldUntil = async ({ name, have, held }: Pinned): Promise<number> => {
    if (held === undefined) return 0;
    const until = timeOf(held.looked) + HELD_MS;
    return (await faults).some((f) => f.name === name && f.have === have) ? 0 : until;
  };
  const pinned = (kind: Thing['kind'], of: readonly Pinned[]): [string, () => Promise<Thing[]>][] =>
    of.map((one) => [
      one.name,
      async () => {
        const { name, have } = one;
        const { newest, unmarked } = await released(ask, one, now);
        const marks: Thing[] =
          unmarked === undefined ? [] : [{ kind: 'marks', name, have, on: dayOf(unmarked) }];
        const until = await heldUntil(one);
        const its = newerThan({ kind, name, have }, newest);
        if (until <= now) return [...marks, ...its];
        return [...marks, ...its.map((t): Thing => ({ ...t, kind: 'held', on: dayOf(until) }))];
      },
    ]);
  /** What our own files say of a day: it is told once that is no later than this. */
  const dated = (on: string, latest: number, thing: Thing): [string, () => Promise<Thing[]>] => [
    thing.name,
    () => Promise.resolve().then(() => (timeOf(on) <= latest ? [thing] : [])),
  ];
  const looks: [string, () => Promise<Thing[]>][] = [
    ['advisories', async () => (await faults).map((f) => ({ kind: 'fault', ...f }))],
    ['sigstore', () => roots(ask, have.roots)],
    ['node', () => node(ask, have.node, now)],
    ['machines', () => machines(ask, have)],
    ...pinned('program', have.programs),
    ...pinned('action', have.actions),
    ...pinned('swift', have.swift),
    ...have.packages.map(({ name, have: version }): [string, () => Promise<Thing[]>] => [
      name,
      async () => newerThan({ kind: 'package', name, have: version }, await onNpm(ask, name, now)),
    ]),
    ...have.ends.map((e) => dated(e.on, now + SOON_MS, { kind: 'ends', ...e })),
    ...have.read.map(({ file, on }) =>
      dated(on, now - READ_MS, { kind: 'read', name: file, have: 'read', on }),
    ),
  ];
  const [things, unread]: [Thing[], string[]] = [[], []];
  // A few at a time, so that nobody takes it for an attack.
  for (let i = 0; i < looks.length; i += 8) {
    const some = looks.slice(i, i + 8);
    const ends = await Promise.allSettled(some.map(([, look]) => look()));
    ends.forEach((end, n) => {
      if (end.status === 'fulfilled') things.push(...end.value);
      else unread.push(some[n]?.[0] ?? '');
    });
  }
  return { day: dayOf(now), things, unread: [...new Set(unread)] };
}

const overNet: Ask = async (url) => {
  // Many machines of GitHub share one address and its limit, so a run says who it is, and to nobody else.
  const token = new URL(url).host === 'api.github.com' ? (process.env['GITHUB_TOKEN'] ?? '') : '';
  const answer = await fetch(url, {
    headers: token === '' ? {} : { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(60_000),
  });
  if (!answer.ok) throw new Error(`${url} said ${String(answer.status)}`);
  return answer.text();
};
async function published(): Promise<{ name: string; have: string }[]> {
  const day = dayOf(Date.now());
  const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
  const exceptions = JSON.parse(read('tools/vuln-exceptions.json')) as Exception[];
  const { stdout } = spawnSync('pnpm', ['audit', '--prod', '--json'], { cwd: ROOT, encoding: 'utf8' });
  const found = [
    ...checkAudit(stdout, exceptions, day),
    ...checkRelay(await relaysAdvisories(), relayVersion(read('relay/Dockerfile')), exceptions, day),
  ];
  const faulty = found.map(({ file }) => {
    const at = file.lastIndexOf('@');
    return { name: file.slice(0, at), have: file.slice(at + 1) };
  });
  return [...new Map(faulty.map((f) => [`${f.name}@${f.have}`, f])).values()];
}

if (isMain(import.meta.url)) {
  const list = await lookAround({ have: haveOf(ROOT), ask: overNet, faults: published, now: Date.now() });
  // One line for the job that writes. What it would refuse is refused here, where the reason is seen.
  const line = JSON.stringify(list);
  readList(line);
  console.log(`found=${line}`);
}
