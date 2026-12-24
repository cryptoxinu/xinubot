import type { Tx } from '../store/index.ts';
import type { Case } from './case.ts';
import { answerFor, isNamedByOwner, siteKey } from './named-sites.ts';
import type { AddressFacts } from './types.ts';

/** Characters that the model may send to a site in one address or field (07, section 11). */
const MAX_ELSEWHERE = 16;
const MAX_NAMED = 128;
/** And in one run with its children: to each site that the owner named, and to all others together. */
const MAX_RUN = 512;
/** Unchanged addresses on sites that the owner did not name, in a run with both flags and its children: of one source, */
const MAX_OF_SOURCE = 10;
/** and of all sources together. */
const MAX_LEARNED = 100;
/** The source of what our own search found. It has no limit of its own, for the search is what a refusal points to. */
const SEARCH = 'search';
/** One source for all addresses of which nobody said where they stood. */
const UNKNOWN = 'unknown';
/** What nobody could count is too much for every limit. */
const UNCOUNTED = Number.MAX_SAFE_INTEGER;

/**
 * How a site came to be written to. `named`: by the owner, or an address on a site that the owner chose for this task.
 * `given`: by a source. `chosen`: typed text on a site that the owner chose for this task. `learned`: an address of
 * somebody else opened as it stood, where only the choice of it tells something. `made_up`: by nobody.
 */
export type How = 'named' | 'given' | 'chosen' | 'learned' | 'made_up';
/** What the model itself put into an address or a field: to whom and how much, never what. */
export interface Outward {
  origin: string;
  how: How;
  characters: number;
  /** Of a learned address: where it was learned. */
  learnedFrom?: string;
}

/** Sub-domain, path, query and fragment count together: each of them reaches whoever answers there. */
export function composedIn(c: Case, a: AddressFacts | undefined): Outward {
  const u = a === undefined ? null : URL.parse(a.url);
  if (a === undefined || u === null) return { origin: 'unknown', how: 'made_up', characters: UNCOUNTED };
  const named = isNamedByOwner(c, u.origin) || answerFor(c, u.origin) === 'yes';
  const stated =
    Number.isSafeInteger(a.composedLength) && a.composedLength >= 0 ? a.composedLength : UNCOUNTED;
  // The tool counts against the nearest address that a source gave. Where none did, all of it was made up.
  const host = named || a.siteGiven ? '' : madeUp(u);
  const whole = [host, u.pathname.slice(1), u.search.slice(1), u.hash.slice(1)].join('').length;
  const characters = a.unchanged ? 0 : a.siteGiven ? stated : Math.max(whole, stated);
  return {
    origin: shownOrigin(u, host),
    how: named ? 'named' : a.siteGiven ? 'given' : 'made_up',
    characters,
  };
}

/** A page that is open was reached somehow, so its site counts as given. */
export function typedInto(c: Case, typed: { origin: string; text: string } | undefined): Outward {
  const u = typed === undefined ? null : URL.parse(typed.origin);
  if (typed === undefined || u?.origin !== typed.origin)
    return { origin: 'unknown', how: 'made_up', characters: UNCOUNTED };
  const isChosen = answerFor(c, u.origin) === 'yes';
  const how = isChosen ? 'chosen' : isNamedByOwner(c, u.origin) ? 'named' : 'given';
  return { origin: siteKey(u.origin), how, characters: typed.text.length };
}

const isNumber = (host: string): boolean => host.startsWith('[') || /^[\d.]+$/.test(host);
/** What a model can choose freely in a host that nobody gave: whoever owns the last two names gets the rest. */
const madeUp = (u: URL): string =>
  (isNumber(u.hostname) ? u.hostname : u.hostname.split('.').slice(0, -2).join('.')) + u.port;

/** The made-up part of a host can be the very text that must not be logged. */
const shownOrigin = (u: URL, host: string): string =>
  host === ''
    ? siteKey(u.origin)
    : `${u.protocol}//${isNumber(u.hostname) ? '*' : ['*', ...u.hostname.split('.').slice(-2)].join('.')}`;

/** Whether an untrusted context may send this much without anybody's yes (R-261). */
export function isWithinLimits(c: Case, o: Outward): boolean {
  if (o.how === 'made_up') return false;
  if (o.how === 'chosen' || o.characters === 0) return true;
  if (o.characters > (o.how === 'named' ? MAX_NAMED : MAX_ELSEWHERE)) return false;
  const [where, p] = o.how === 'named' ? ["how = 'named' AND origin = ?", [o.origin]] : ["how = 'given'", []];
  return sumOf(c, 'ifnull(sum(characters), 0)', where, p) + o.characters <= MAX_RUN;
}

/** Where an address was learned, as the tool states it. A page is one source with `www.` and without. */
export const sourceOf = (a: AddressFacts | undefined): string => {
  const from: unknown = a?.learnedFrom;
  return typeof from === 'string' && /^[^\s\p{C}]{1,512}$/u.test(from) ? siteKey(from) : UNKNOWN;
};

/**
 * Which limit keeps a run with both flags from opening one more address that it learned. Whoever wrote a source chose its
 * links, and which of them a run takes can spell a text to them, whatever the hosts are called.
 */
export function learnedLimit(c: Case, source: string): 'source' | 'run' | null {
  const learned = "how = 'learned'";
  if (sumOf(c, 'count(*)', learned, []) >= MAX_LEARNED) return 'run';
  if (source === SEARCH) return null;
  return sumOf(c, 'count(*)', `${learned} AND learned_from = ?`, [source]) < MAX_OF_SOURCE ? null : 'source';
}

/** What the model is told of each refusal of an address, so that it takes another way and does not try again. */
export const ADDRESS_REFUSALS: Readonly<Record<string, string>> = {
  'tight.use_search':
    'You wrote or changed this address yourself, so it was not opened. Take the address of the page from a search ' +
    'result, or ask the owner for it.',
  'tight.learned_source':
    `This task has opened ${MAX_OF_SOURCE} links of this one source (a page, mail, message or file), which is the most. ` +
    'No other link of that source opens now. Search for the page, take a link of another source, or ask the owner for ' +
    'the address.',
  'tight.learned_run':
    `This task has opened ${MAX_LEARNED} links, which is the most, and results of the search count too. Do not search ` +
    'for another way to the page. Finish with what you have read and tell the owner what is missing. A site that the ' +
    'owner names in a message still opens.',
};

function sumOf(c: Case, what: string, where: string, p: string[]): number {
  // An action that is stored was counted when it was judged first.
  const own = c.a.actionId === undefined ? null : c.a.stepId;
  const row = c.t
    .prepare(`SELECT ${what} AS n FROM outward_text WHERE root_id = ? AND step_id IS NOT ? AND ${where}`)
    .get([c.run.rootId, own, ...p]);
  return Number(row?.['n']);
}

/** What an untrusted context sends without anybody's yes counts for the rest of its run. */
export function countOutward(c: Case, outward: readonly Outward[]): void {
  if (!c.a.labels.untrusted) return;
  for (const { origin, how, characters, learnedFrom = null } of outward)
    c.t
      .prepare(
        `INSERT INTO outward_text (root_id, step_id, origin, how, characters, learned_from, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run([c.run.rootId, c.a.stepId, origin, how, characters, learnedFrom, c.now]);
}

/** The counts of a task that has ended. */
export function dropCounts(t: Tx): void {
  t.prepare(
    `DELETE FROM outward_text WHERE root_id NOT IN
       (SELECT root_id FROM runs WHERE state IN ('queued', 'running', 'needs_owner'))`,
  ).run([]);
}
