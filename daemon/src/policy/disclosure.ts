import type { Case } from './case.ts';
import { mcpServer } from './settings.ts';
import type { Sink } from './types.ts';

/** An address, a telephone number, or eight digits in a row: what a search must not carry out of a private context. */
const CONTACT_DETAILS = [
  /[^\s@]+@[^\s@]+\.[^\s@]+/,
  /\p{Nd}{8}/u,
  /(?:\+|\b00)[\p{Nd}\s()./-]{7,}\p{Nd}/u,
  /(?<!\p{Nd})(?:\(?\p{Nd}{2,5}\)?[\s./-]{1,2}){1,4}\p{Nd}{2,5}(?!\p{Nd})/u,
];
const MIN_PHONE_DIGITS = 7;
/** A day is no telephone number, though it is written like one. */
const DATES =
  /(?<!\p{Nd})(?:(?:19|20)\p{Nd}{2}([-./])\p{Nd}{1,2}\1\p{Nd}{1,2}|\p{Nd}{1,2}([-./])\p{Nd}{1,2}\2(?:19|20)\p{Nd}{2})(?!\p{Nd})/gu;

export function carriesContactDetails(query: string): boolean {
  const text = query
    .normalize('NFKC')
    .replaceAll(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, '')
    .replaceAll(DATES, ' ');
  return CONTACT_DETAILS.some((find) => {
    const hit = find.exec(text)?.[0];
    return (
      hit !== undefined && (hit.includes('@') || (hit.match(/\p{Nd}/gu)?.length ?? 0) >= MIN_PHONE_DIGITS)
    );
  });
}

/**
 * Where the content of this action goes. A tool of a server is never the owner's own account, whatever it claims, and
 * an effect outside that does not say counts as any other place.
 */
export function sinkOf(c: Case): Sink | null {
  const { sink, tool } = c.a;
  if (mcpServer(tool) !== null) return { kind: 'other', names: sink?.names ?? tool };
  if (c.sends) return { kind: 'send', names: sink?.names ?? '' };
  if (c.a.typed !== undefined) return { kind: 'other', names: c.a.typed.origin };
  if (sink?.kind === 'send') return { kind: 'other', names: sink.names };
  return sink ?? (c.external ? { kind: 'other', names: tool } : null);
}

/** Whether text that somebody untrusted may have steered carries private things to a new place (R-023, rule 8). */
export function disclosureOf(c: Case): 'none' | 'logged' | 'ask' {
  const { labels, run } = c.a;
  const sink = sinkOf(c);
  switch (sink?.kind) {
    case undefined:
    case 'own_account_read':
    case 'listed_reader': // judged by its address
      return 'none';
    case 'listed_search':
      return labels.private && carriesContactDetails(sink.query) ? 'ask' : 'none';
    case 'send': {
      const known = new Set([...(c.a.ownRecords ?? []), `memory:${run.space}`]);
      if (typeof c.a.destination === 'string') known.add(c.a.destination);
      const foreign = labels.privateSources.some((s) => /^memory:.*:sensitive$/.test(s) || !known.has(s));
      return labels.untrusted && foreign ? 'ask' : 'none';
    }
    case 'other':
      if (!labels.private) return 'none';
      return labels.untrusted ? 'ask' : 'logged';
  }
}
