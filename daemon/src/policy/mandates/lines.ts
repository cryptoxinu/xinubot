import type { MandateTermView, MandateView, Subject } from '@xinu/proto';
import { visible } from '../odd-characters.ts';

const MOST_TERMS = 8;
const MOST_WORDS = 60;
const SOME = 3;

/** An address or a name in our line: on one line, and never long enough to push the rest away. */
const named = (words: string): string => {
  const one = visible(words);
  return one.length > MOST_WORDS ? `${one.slice(0, MOST_WORDS)}…` : one;
};
const several = (all: readonly string[]): string =>
  `${all.slice(0, SOME).map(named).join(', ')}${all.length > SOME ? ` and ${all.length - SOME} more` : ''}`;

const SEEN = {
  ...{ only_owner: 'which nobody else sees', shared: 'which others see' },
  unknown: 'of which nobody can say who sees it',
} as const;
/** Whom or what a term is about, in words that a bot can act on. */
export function subjectLine(s: Subject): string {
  switch (s.kind) {
    case 'contact':
      return `to ${named(s.handle)}`;
    case 'conversation':
      return `in the conversation ${named(s.conversation)}`;
    case 'recipients':
      return `to exactly ${several(s.handles)}`;
    case 'people':
      return `to ${several(s.handles)}`;
    case 'domain':
      return `to anyone at ${named(s.domain)}`;
    case 'contacts_group':
      return `to the group ${named(s.group)}`;
    case 'calendar':
      return `in the calendar ${named(s.name)}, ${SEEN[s.audience]}${s.readers.length === 0 ? '' : ` (${several(s.readers)})`}`;
    case 'wrote_first':
      return 'to whoever wrote first';
    case 'site':
      return `on ${named(s.origin)}`;
    case 'folder':
      return `in the folder ${named(s.folderId)}`;
    case 'command':
      return `the command ${named(s.prefix.join(' '))}`;
    case 'account':
      return `with the account ${named(s.account)}`;
    case 'app':
      return `in the app ${named(s.bundleId)}`;
    case 'job':
      return `for the job ${named(s.name)}`;
    case 'packages':
      return 'for the packages that you signed';
    case 'errand':
      return 'for one errand';
  }
}
export function termLine({ grant: g, leftToday }: MandateTermView): string {
  const left = leftToday === undefined ? '' : ` (${leftToday} left today)`;
  return `${named(`${g.tool}.${g.operation}`)} ${subjectLine(g.subject)}${left}`;
}

const dollars = (micro: number): string => `$${(Math.floor(micro / 10_000) / 100).toFixed(2)}`;

/** Rule 31: what a bound run is told of its own mandate, and of no other: what it may do, and what is left. */
export function mandateLine(m: MandateView): string {
  const terms = m.terms.filter((x) => x.state === 'in_force').map(termLine);
  const more = terms.length - MOST_TERMS;
  const may =
    terms.length === 0
      ? 'nothing outside without asking'
      : `${terms.slice(0, MOST_TERMS).join('; ')}${more > 0 ? `; and ${more} more, which the tool mandate lists` : ''}`;
  return `This work has a mandate. Allowed without asking: ${may}. Left: ${dollars(m.left.dayMicro)} today, ${dollars(m.left.monthMicro)} this month.`;
}
