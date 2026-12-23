import type { Tx } from '../store/index.ts';
import type { Case } from './case.ts';
import { isNamedByOwner } from './named-sites.ts';
import type { AddressFacts } from './types.ts';

/** Characters that the model may send to a site in one address or field (07, section 11). */
const MAX_ELSEWHERE = 16;
const MAX_NAMED = 128;
/** And in one run with its children: to each site that the owner named, and to all others together. */
const MAX_RUN = 512;
/** What nobody could count is too much for every limit. */
const UNCOUNTED = Number.MAX_SAFE_INTEGER;

/** What the model itself put into an address or a field: to whom and how much, never what. */
export interface Outward {
  origin: string;
  named: boolean;
  characters: number;
}

/** Sub-domain, path, query and fragment count together: each of them reaches whoever answers there. */
export function composedIn(c: Case, a: AddressFacts | undefined): Outward {
  const u = a === undefined ? null : URL.parse(a.url);
  if (a === undefined || u === null) return { origin: 'unknown', named: false, characters: UNCOUNTED };
  const named = isNamedByOwner(c, u.origin);
  const host = named || a.siteGiven ? '' : madeUp(u);
  const parts = [host, u.pathname.slice(1), u.search.slice(1), u.hash.slice(1)];
  const counted = parts.reduce((n, part) => n + part.length, 0);
  const stated = Number.isSafeInteger(a.queryLength) && a.queryLength >= 0 ? a.queryLength : UNCOUNTED;
  return { origin: shownOrigin(u, host), named, characters: Math.max(counted, stated) };
}

export function typedInto(c: Case, typed: { origin: string; text: string }): Outward {
  const u = URL.parse(typed.origin);
  if (u?.origin !== typed.origin) return { origin: 'unknown', named: false, characters: UNCOUNTED };
  return { origin: u.origin, named: isNamedByOwner(c, u.origin), characters: typed.text.length };
}

const isNumber = (host: string): boolean => host.startsWith('[') || /^[\d.]+$/.test(host);
/** What a model can choose freely in a host that nobody gave: whoever owns the last two names gets the rest. */
const madeUp = (u: URL): string =>
  (isNumber(u.hostname) ? u.hostname : u.hostname.split('.').slice(0, -2).join('.')) + u.port;

/** The made-up part of a host can be the very text that must not be logged. */
const shownOrigin = (u: URL, host: string): string =>
  host === ''
    ? u.origin
    : `${u.protocol}//${isNumber(u.hostname) ? '*' : ['*', ...u.hostname.split('.').slice(-2)].join('.')}`;

/** Whether an untrusted context may send this much without anybody's yes (R-020, step 7 (b)). */
export function isWithinLimits(c: Case, o: Outward): boolean {
  if (o.characters === 0) return true;
  if (o.characters > (o.named ? MAX_NAMED : MAX_ELSEWHERE)) return false;
  // An action that is stored was counted when it was judged first.
  const own = c.a.actionId === undefined ? null : c.a.stepId;
  const sum = c.t
    .prepare(
      `SELECT ifnull(sum(characters), 0) AS n FROM outward_text
       WHERE root_id = ? AND CASE ? WHEN 1 THEN origin = ? ELSE named = 0 END AND step_id IS NOT ?`,
    )
    .get([c.run.rootId, Number(o.named), o.origin, own]);
  return Number(sum?.['n']) + o.characters <= MAX_RUN;
}

/** What an untrusted context sends without anybody's yes counts for the rest of its run. */
export function countOutward(c: Case, outward: readonly Outward[]): void {
  if (!c.a.labels.untrusted) return;
  for (const { origin, named, characters } of outward)
    c.t
      .prepare(
        `INSERT INTO outward_text (root_id, step_id, origin, named, characters, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run([c.run.rootId, c.a.stepId, origin, Number(named), characters, c.now]);
}

/** The counts of a task that has ended. */
export function dropCounts(t: Tx): void {
  t.prepare(
    `DELETE FROM outward_text WHERE root_id NOT IN
       (SELECT root_id FROM runs WHERE state IN ('queued', 'running', 'needs_owner'))`,
  ).run([]);
}
