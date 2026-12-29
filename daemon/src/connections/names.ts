import { descriptorNamed, partsOf } from './registry.ts';
import type { ServiceView } from '@xinu/proto';

// How a service is found by what somebody calls it (rules 40 and 59). Only names of this build are compared, and nothing
// is looked up outside of it.

/** What a name may lead to. */
export interface Nameable {
  id: string;
  name: string;
  aliases: readonly string[];
  /** What it is for: "mail", "chat". Of a suite, that of each of its parts. */
  kinds: readonly string[];
  /** False: it is in the list, and today nobody can connect it. `note` says why. */
  available: boolean;
  note?: string;
}
export type Match =
  /** An address, a path, or whatever else is no name (rule 57). */
  | { is: 'no_name' }
  | { is: 'one'; service: Nameable }
  | { is: 'several'; services: Nameable[] }
  | { is: 'none'; nearest: string[] };

const MOST_CHARS = 80;
const NEAREST = 3;

/** What people call a kind of service. One of these words by itself names no service, but all of that kind. */
const KINDS: Readonly<Record<string, readonly string[]>> = {
  mail: ['mail', 'mails', 'email', 'emails', 'e mail', 'inbox', 'mailbox'],
  calendar: ['calendar', 'calendars', 'agenda', 'appointments', 'meetings', 'schedule'],
  chat: ['chat', 'chats', 'messages', 'messenger'],
  files: ['files', 'file', 'drive', 'documents', 'docs', 'cloud storage', 'cloud files'],
};
export const KIND_WORDS: readonly string[] = Object.values(KINDS).flat();
/** Words around a name that are no part of it. */
const AROUND = new Set(
  `my our the a an this that work personal private business company account accounts service services app apps please
  connect link add to for with of and`.split(/\s+/),
);

/** Small letters without accents, and one space between words. Latin letters stand apart from those of other scripts. */
export function plainWords(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replaceAll('ß', 'ss')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/(?<=[a-z0-9])(?=[^\sa-z0-9])|(?<=[^\sa-z0-9])(?=[a-z0-9])/gu, ' ')
    .trim();
}
const holds = (words: string, part: string): boolean => part !== '' && ` ${words} `.includes(` ${part} `);
// A request for the read-only connection never offers the directory server, even in a build without notices.
const NOTICES = /\b(git ?hub|linear|sentry) notices\b/g;
const callsOf = (n: Nameable): string[] =>
  [n.name, ...n.aliases].map((w) => plainWords(w).replace(/^(?:an?|the) /, '')).filter((w) => w !== '');
/** The words that are left once those around a name are gone. Of a name, too: "Bank of America". */
const coreOf = (words: string): string =>
  words
    .split(' ')
    .filter((w) => !AROUND.has(w))
    .join(' ');
/** A name of nothing but such words names nothing. */
export const isOnlyAround = (name: string): boolean => coreOf(plainWords(name)) === '';
const kindsIn = (words: string): string[] =>
  Object.entries(KINDS).flatMap(([kind, said]) => (said.some((w) => holds(words, w)) ? [kind] : []));
/** The kind that these words mean when they say nothing else. */
const kindOf = (words: string): string | undefined =>
  Object.entries(KINDS).find(([, said]) => said.includes(words))?.[0];

/** What is no name: an address, a path, a person at a server, or a text that is too long for one. */
const isNoName = (text: string): boolean =>
  text.length > MOST_CHARS ||
  /[/\\@:?#%=<>{}[\]|\p{Cc}]/u.test(text) ||
  /[\p{L}\p{N}]\.[\p{L}\p{N}]/u.test(text) ||
  plainWords(text) === '';

const only = (services: Nameable[], none: () => Match): Match => {
  // Of several, what can be connected today is what the owner chooses from.
  const open = services.filter((s) => s.available);
  const those = open.length > 0 ? open : services;
  const [first] = those;
  if (first === undefined) return none();
  return those.length === 1 ? { is: 'one', service: first } : { is: 'several', services: those };
};

/** Which service somebody means by this. */
export function serviceCalled(text: string, all: readonly Nameable[]): Match {
  const raw = text.trim().toLowerCase();
  // A service may be called like an address: "Monday.com". Then it is asked for by exactly that name.
  const literal = all.filter((n) => [n.name, ...n.aliases].some((w) => w.toLowerCase() === raw));
  if (literal.length > 0) return only(literal, () => ({ is: 'none', nearest: [] }));
  if (isNoName(text)) return { is: 'no_name' };

  const whole = plainWords(text);
  const words = coreOf(whole);
  for (const [, service] of whole.matchAll(NOTICES))
    if (!all.some((n) => n.id === service?.replace(' ', '') + '_notices')) return { is: 'none', nearest: [] };
  if ((words === 'github' || words === 'git hub') && !all.some((n) => n.id === 'mcp.github'))
    return { is: 'none', nearest: [] };
  const none = (): Match => ({ is: 'none', nearest: nearest(words === '' ? whole : words, all) });
  const exact = all.filter((n) =>
    callsOf(n).some((w) => w === whole || (words !== '' && coreOf(w) === words)),
  );
  if (exact.length > 0) return only(exact, none);
  if (words === '') return none();
  const kind = kindOf(words);
  if (kind !== undefined)
    return only(
      all.filter((n) => n.kinds.includes(kind) || callsOf(n).some((w) => holds(w, words))),
      none,
    );
  const within = all.filter((n) => callsOf(n).some((w) => holds(w, words)));
  if (within.length > 0) return only(within, none);
  // "Google for my mail" has a name in it. The longest one counts: "Own notes" is not "Notes".
  const longest = all.map((n) => ({
    n,
    size: Math.max(0, ...callsOf(n).map((w) => (coreOf(w) !== '' && holds(whole, w) ? w.length : 0))),
  }));
  const most = Math.max(0, ...longest.map((x) => x.size));
  return only(
    longest.flatMap((x) => (most > 0 && x.size === most ? [x.n] : [])),
    none,
  );
}

/** The names that are written most like it. */
function nearest(words: string, all: readonly Nameable[]): string[] {
  return all
    .filter((n) => n.available)
    .map((n) => ({
      name: n.name,
      far: Math.min(...callsOf(n).map((w) => distance(words, w) / Math.max(words.length, w.length))),
    }))
    .sort((a, b) => a.far - b.far || (a.name < b.name ? -1 : 1))
    .slice(0, NEAREST)
    .map((x) => x.name);
}
/** How many letters have to be put in, taken out or changed to make one word of the other. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1)
      next.push(
        Math.min(
          (row[j] ?? 0) + 1,
          (next[j - 1] ?? 0) + 1,
          (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
        ),
      );
    row = next;
  }
  return row[b.length] ?? 0;
}

/**
 * Whether somebody has named this service in what they said. `byKind`: the kinds of it that are enough, as in "connect
 * my mail". A name may have an ending of its own ("Googles").
 */
export function isNamedIn(said: string, n: Nameable, byKind: readonly string[]): boolean {
  const plain = plainWords(said);
  const words = ['mcp.github', 'mcp.linear', 'mcp.sentry'].includes(n.id)
    ? plain.replace(NOTICES, '')
    : plain;
  if (kindsIn(words).some((k) => byKind.includes(k) && n.kinds.includes(k))) return true;
  return callsOf(n).some((w) => new RegExp(`(?<![^ ])${w}\\p{L}{0,2}(?![^ ])`, 'u').test(words));
}

/** What can be asked for by its name: every service that the page lists, but for the one that wants an address. */
export function nameables(services: readonly ServiceView[]): Nameable[] {
  return services.flatMap((s): Nameable[] => {
    const own = descriptorNamed(s.id);
    if (own?.byAddress === true) return [];
    const parts = partsOf(s.id);
    const said = [s.name, ...s.aliases, ...parts.map((p) => p.name)].map(plainWords).join(' ');
    // A connector of a bot is never "my mail", whatever the bot has called it.
    const isOfBot = own?.bareName !== undefined;
    const kinds = isOfBot
      ? []
      : [s.group, ...parts.flatMap((p) => [p.group, p.accountKind]), ...kindsIn(said)];
    return [
      {
        ...{ id: s.id, name: s.name, aliases: s.aliases, available: s.available },
        kinds: [...new Set(kinds)].filter((k) => Object.hasOwn(KINDS, k)),
        ...(s.note === undefined ? {} : { note: s.note }),
      },
    ];
  });
}
