import type { DigestCard, DigestItem } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { maybeBooking } from './booking-words.ts';
import { type Handle, domainOf } from './handles.ts';

// What a mailbox, a chat or a conversation hands to whatever waits for new messages. Everything in it is from outside.

/** One new message. `dedupeKey` is made of the id of the service and of nothing that a sender can choose. */
export interface NewItem {
  accountId: string;
  itemId: string;
  dedupeKey: string;
  at: number;
  conversation: string;
  facts: MessageFacts;
}
export interface MessageFacts {
  from: Handle | null;
  to: Handle[];
  subject: string;
  text: string;
  labels: string[];
  channel?: Handle;
  hasAttachment: boolean;
  /** Of a mail: one of its files is of a kind and a size that a ticket has. */
  hasBookingFile?: true;
  knownSender: boolean;
  /** Addressed to the owner by name, and not through a list. */
  direct: boolean;
  mentionsOwner: boolean;
  audience?: string;
  /** The receiving server says that the message is of the sender that it names. */
  authenticated: boolean;
}

const TEXT_FIELDS = ['from', 'from_domain', 'to', 'subject', 'text', 'label', 'channel', 'audience'] as const;
const YES_NO_FIELDS = [
  ...(['has_attachment', 'direct', 'mentions_owner', 'known_sender', 'authenticated'] as const),
] as const;
export type FilterField = (typeof TEXT_FIELDS)[number] | (typeof YES_NO_FIELDS)[number];
/** All of them must match. A field that is true or false takes `'true'` or `'false'`. */
export type MessageFilter = { field: FilterField; op: 'contains' | 'equals'; value: string }[];

const MOST_ENTRIES = 20;
const MOST_VALUE = 500;
/** What a stranger can write into a message as they like, unless the server has checked it. */
const NEEDS_PROOF: ReadonlySet<FilterField> = new Set(['from', 'from_domain', 'audience']);

const isIn = <T extends string>(list: readonly T[], v: unknown): v is T => list.some((x) => x === v);
const refusal = (message: string, field = 'filter'): XinuError =>
  new XinuError('invalid_argument', message, { field });

/**
 * Reads a filter as somebody wrote it down. One that is empty would let every message through, so it is refused. `at`: how
 * the place is called where it stands.
 */
export function filterOf(v: unknown, at = 'filter'): MessageFilter {
  const wrong = (message: string): XinuError => refusal(message, at);
  if (!Array.isArray(v) || v.length === 0) throw wrong('a filter names at least one field');
  if (v.length > MOST_ENTRIES) throw wrong(`a filter has at most ${MOST_ENTRIES} entries`);
  return v.map((x: unknown) => {
    const { field, op, value } = (x ?? {}) as Record<string, unknown>;
    if (typeof value !== 'string' || value.trim() === '' || value.length > MOST_VALUE)
      throw wrong('each entry of a filter has a value');
    if (op !== 'contains' && op !== 'equals') throw wrong('an entry of a filter contains or equals');
    if (isIn(YES_NO_FIELDS, field)) {
      if (op !== 'equals' || (value !== 'true' && value !== 'false'))
        throw wrong(`${field} equals true or false`);
      return { field, op, value };
    }
    if (!isIn(TEXT_FIELDS, field)) throw wrong('there is no such field');
    return { field, op, value };
  });
}

const plain = (s: string): string => s.normalize('NFKC').trim().toLowerCase();
const textsOf = (f: MessageFacts, field: (typeof TEXT_FIELDS)[number]): string[] => {
  const from = f.from?.value;
  switch (field) {
    case 'from':
      return from === undefined ? [] : [from];
    case 'from_domain':
      return from === undefined || f.from?.kind !== 'email' ? [] : [domainOf(from)];
    case 'to':
      return f.to.map((h) => h.value);
    case 'subject':
      return [f.subject];
    case 'text':
      return [f.text];
    case 'label':
      return f.labels;
    case 'channel':
      return f.channel === undefined ? [] : [f.channel.value];
    case 'audience':
      return f.audience === undefined ? [] : [f.audience];
  }
};
const saysYes = (f: MessageFacts, field: (typeof YES_NO_FIELDS)[number]): boolean => {
  switch (field) {
    case 'has_attachment':
      return f.hasAttachment;
    case 'direct':
      return f.direct;
    case 'mentions_owner':
      return f.mentionsOwner;
    case 'known_sender':
      return f.knownSender;
    case 'authenticated':
      return f.authenticated;
  }
};
/** `from_domain` with `example.com` also means what is below it, and never `notexample.com`. */
const isBelow = (domain: string, of: string): boolean => domain === of || domain.endsWith(`.${of}`);

/** Whether a message is one of those that were asked for. `isOwn`: the account sent it itself, and it never is. */
export function matches(filter: MessageFilter, f: MessageFacts, isOwn: boolean): boolean {
  if (filter.length === 0) throw refusal('a filter names at least one field');
  if (isOwn) return false;
  const takesAnyone = filter.some((e) => e.field === 'authenticated' && e.value === 'false');
  return filter.every((e) => {
    if (isIn(YES_NO_FIELDS, e.field))
      // `authenticated: false` says that the sender need not be proved, and not that they must be a stranger.
      return e.field === 'authenticated' && takesAnyone ? true : String(saysYes(f, e.field)) === e.value;
    if (NEEDS_PROOF.has(e.field) && !f.authenticated && !takesAnyone) return false;
    const wanted = plain(e.value);
    return textsOf(f, e.field).some((x) => {
      const has = plain(x);
      if (e.field === 'from_domain' && e.op === 'equals') return isBelow(has, wanted);
      return e.op === 'equals' ? has === wanted : has.includes(wanted);
    });
  });
}

/** What one firing tells of a message: who, when and where, and no word of it. */
export interface MessageEvent {
  kind: 'mail' | 'slack' | 'text';
  accountId: string;
  itemId: string;
  conversation: string;
  at: number;
  /** Who sent it stands first, when that is known. */
  participants: { handle: Handle; audience?: string }[];
  /** The receiving server says that it is of whom it names as its sender. */
  authenticated: boolean;
  /**
   * Of a mail: a word of a booking stands in its subject, and a day in its text or a file beside it that can hold one. Code
   * has looked, and says no more.
   */
  booking?: true;
  /** How the tool of this channel names it, for a run that is to read it. */
  ref?: Record<string, string>;
}
export const eventOf = (kind: MessageEvent['kind'], i: NewItem): MessageEvent => ({
  ...{ kind, accountId: i.accountId, itemId: i.itemId, conversation: i.conversation, at: i.at },
  authenticated: i.facts.from !== null && i.facts.authenticated,
  ...(kind === 'mail'
    ? { ref: { channel: kind, account: i.accountId, threadId: i.conversation, messageId: i.itemId } }
    : {}),
  ...(kind === 'mail' && maybeBooking(i.facts.subject, i.facts.text, i.facts.hasBookingFile)
    ? { booking: true as const }
    : {}),
  participants: [...(i.facts.from === null ? [] : [i.facts.from]), ...i.facts.to].map((handle) => ({
    handle,
  })),
});

/** What code knows of the messages that a digest is made of. */
export interface DigestInput {
  id: string;
  /** So many did not fit in. */
  omitted: number;
  items: {
    /** `<account id>/<conversation>/<item id>`. */
    ref: string;
    /** What "Draft a reply" answers. Without it there is no such button. */
    thread?: Record<string, string>;
    /** Who wrote it, as the service has it. */
    sender?: string;
    /** Where the service itself shows it. Empty when it has no such place. */
    link: string;
    mustShow: boolean;
    answered: boolean;
    /** The line for it when the model left it out. */
    fallback: string;
    notRead: string[];
  }[];
}
const LINK = /\bhttps?:\/\/[^\s<>"')\]]+/gi;

/**
 * Puts right what a model said of messages (rule 34): nothing that is not there, nothing left out that must be shown, no
 * address in its words, as the one that code holds stands beside them, and no "asks you" where the owner has answered.
 */
export function checkDigest(card: DigestCard, input: DigestInput): DigestCard {
  const known = new Map(input.items.map((i) => [i.ref, i]));
  const used = new Set<string>();
  const items = card.items.flatMap((i): DigestItem[] => {
    const of = known.get(i.source.ref);
    if (of === undefined || used.has(i.source.ref)) return [];
    used.add(i.source.ref);
    const asksOwner = i.asksOwner && !of.answered;
    return [
      {
        ...{ id: i.id, source: i.source, ...(i.section === undefined ? {} : { section: i.section }) },
        ...{ ...saidOf(of), title: unlinked(i.title) || of.fallback, asksOwner },
        summary: [unlinked(i.summary), ...of.notRead].join('\n'),
        actions: actionsOf(i.actions, of.thread !== undefined, asksOwner),
      },
    ];
  });
  const dropped = input.items.filter((i) => !used.has(i.ref));
  const back = dropped
    .filter((i) => i.mustShow)
    .map((i): DigestItem => ({
      ...{ id: `${input.id}:${i.ref}`, title: i.fallback, summary: i.notRead.join('\n'), ...saidOf(i) },
      ...{ source: { kind: card.items[0]?.source.kind ?? 'mail', ref: i.ref }, asksOwner: false },
      actions: actionsOf(['open', 'dismiss'], i.thread !== undefined, false),
    }));
  const all = [...items, ...back];
  return {
    ...card,
    leftOut: input.omitted + dropped.length - back.length,
    items: [...all.filter((i) => i.asksOwner), ...all.filter((i) => !i.asksOwner)],
  };
}
const unlinked = (s: string): string => s.replaceAll(LINK, '').replaceAll(/ {2,}/g, ' ').trim();
const saidOf = ({ sender = '', link }: DigestInput['items'][number]) => ({
  ...(sender === '' ? {} : { sender }),
  ...(link === '' ? {} : { link }),
});
function actionsOf(
  given: readonly DigestItem['actions'][number][],
  canReply: boolean,
  asksOwner: boolean,
): DigestItem['actions'] {
  const rest = given.filter((a) => a !== 'draft_reply');
  if (!canReply) return rest;
  if (asksOwner) return ['draft_reply', ...rest];
  return given.includes('draft_reply') ? [...given] : rest;
}
