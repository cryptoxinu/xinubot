import { withoutMarks } from '../../connectors/mail/message.ts';
import type { MailMessage, Named, Whole } from '../../connectors/mail/types.ts';
import { isShared, registrable } from '../../trackers/domains.ts';
import { LINKS, MOST_QUOTE, isEnglish, linesOf, ownPart } from '../text.ts';
import type { Candidate, NoticedKind } from '../types.ts';
import { clockAt, plusDays } from '../words.ts';

export const DAY = 24 * 60 * 60_000;

/** One mail as the look has read it, with what only the daemon knows of its sender. */
export interface Read {
  w: Whole;
  /** The same without secrets. */
  m: MailMessage;
  space: string;
  accountId: string;
  own: readonly string[];
  now: number;
  zone: string;
  /** The day on which it was written, for the owner, and the one that it is now. */
  day: string;
  today: string;
  labels: Candidate['labels'];
  /** The owner has written to this address. */
  isKnown: (handle: string) => boolean;
  /** There was a mail from this sender before this one. */
  wasBefore: boolean;
  /** Where its service shows it in a browser. Empty for a mailbox that is known by its server alone. */
  link: string;
  /** How long the owner takes to answer them, where that is known. */
  takes?: number;
}

/**
 * One thing that a mail could be about. Code finds these cheaply and too many of them; which of them it is about says a
 * model (`judge.ts`), and it says no more than that. `make` reads each fact of the card out of the source: null where what
 * such a card needs does not stand there.
 */
export interface Guess {
  kind: NoticedKind;
  /** It says so itself, in a way that leaves nothing to judge. */
  isSure: boolean;
  /** `line`: the sentence that was found to say it. Without one code takes the likeliest. */
  make: (line: string | null) => Candidate | null;
}

export const cut = (s: string, most: number): string =>
  s.length <= most ? s : `${s.slice(0, most - 1).trimEnd()}…`;
/** Of a mail, what a card says of it: a link is none that anybody could tap or read as an address of ours. */
const withoutLinks = (s: string): string => s.replace(LINKS, '…').replace(/\s+/g, ' ').trim();

const LONGEST_LINE = 2 * MOST_QUOTE;
const ownWords = (r: Read): string => ownPart(withoutMarks(r.m.text));
/** What was written in it, sentence by sentence, or nothing for a language that the lists do not know. */
export const sentencesFor = (r: Read): string[] => {
  const own = ownWords(r);
  return isEnglish(own) ? linesOf(own).map((s) => cut(withoutLinks(s), LONGEST_LINE)) : [];
};
/** The subject and what they wrote themselves. */
export const wordsOf = (r: Read): string => `${r.m.subject}\n${ownWords(r)}`;
export const isPast = (r: Read, day: string): boolean => clockAt(plusDays(day, 1), 0, r.zone) <= r.now;

/** Together so short that a row of Today, which is cut at 80 characters, still shows whose it is. */
const MOST_NAME = 22;
const MOST_ADDRESS = 34;
/** The end of an address says whose it is, so a long one loses its beginning. */
const endOf = (address: string): string =>
  address.length <= MOST_ADDRESS ? address : `…${address.slice(1 - MOST_ADDRESS)}`;
/** What somebody calls themselves. One who calls themselves an address or a site has no name: that is how others are played. */
export function nameOf(p: { handle: string; name: string | null }): string {
  const name = (p.name ?? '')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  const isAddress = /@|[\p{L}\p{N}-]\.\p{L}{2,}/u.test(name);
  return name === '' || isAddress ? endOf(p.handle) : cut(name.split(',')[0]?.trim() ?? name, MOST_NAME);
}
/** The name that anybody can choose, and beside it what nobody can: `Dana Reed (dana@firm.example)`. */
export function shownAs(p: { handle: string; name: string | null }, proven = p.handle): string {
  const name = nameOf(p);
  return name === endOf(p.handle) ? endOf(proven) : `${name} (${endOf(proven)})`;
}
const NOBODY = { handle: '', name: null };
export const senderOf = ({ w }: Pick<Read, 'w'>): { handle: string; name: string | null } =>
  w.from === null ? NOBODY : personOf(w.from);
export const personOf = (p: Named): { handle: string; name: string | null } => ({
  handle: p.handle.value,
  name: p.name,
});

/** The name that somebody has registered for themselves: null where anybody gets an address. */
export function ownDomain(host: string): string | null {
  const own = registrable(host);
  return own === null || isShared(own) ? null : own;
}
/** Whose a mail is: the name they have registered, or the whole address where anybody gets one. */
export const houseOf = (address: string): string => ownDomain(address.split('@').at(-1) ?? '') ?? address;
/** The same of a sender who is proven to be who they say. */
export const provenHouse = (r: Pick<Read, 'w' | 'own'>): string | null => {
  const { handle } = senderOf(r);
  return handle === '' || r.w.authenticated !== 'pass' || r.own.includes(handle) ? null : houseOf(handle);
};
/** Nobody whom the owner ever wrote to, or nobody can say that it is them: rows alone, until the owner acts on one. */
export const strangeness = (r: Read): { isStranger?: true } =>
  r.w.authenticated === 'pass' && r.isKnown(senderOf(r).handle) ? {} : { isStranger: true };

export function made(
  r: Read,
  c: Pick<Candidate, 'kind' | 'key' | 'alike' | 'title' | 'why' | 'fields' | 'endsAt'> &
    Partial<Pick<Candidate, 'quote' | 'clock' | 'showsAt'>>,
): Candidate {
  const { threadId, id: messageId } = r.w;
  const from = r.w.sent ? 'You' : shownAs(senderOf(r));
  return {
    ...c,
    title: cut(c.title, 200),
    ...(c.quote === undefined ? {} : { quote: cut(c.quote, MOST_QUOTE) }),
    ...{ space: r.space, showsAt: c.showsAt ?? r.now, accountId: r.accountId, labels: r.labels },
    fields: {
      threadId,
      messageId,
      askedAt: r.w.date,
      ...(c.fields.domain === undefined ? {} : { handle: senderOf(r).handle }),
      ...c.fields,
    },
    from: [
      {
        ...{ kind: 'mail', label: cut(`${from}: ${withoutLinks(r.m.subject)}`, 200) },
        ...{ accountId: r.accountId, threadId, messageId },
        ...(r.link === '' ? {} : { url: r.link }),
      },
    ],
  };
}
