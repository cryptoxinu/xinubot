import type { Account, Credentials } from '../../connections/types.ts';
import type { Handle } from '../shared/handles.ts';

/** How one mail is named, everywhere: the ids of a service are unique in one account only (rule 1). */
export interface MailRef {
  account: string;
  threadId: string;
  messageId: string;
}
/** A `MailRef` as the `thread` of a draft takes it. */
export type MailThreadRef = { channel: 'mail' } & MailRef;

export interface MailQuery {
  text?: string;
  from?: string;
  to?: string;
  subject?: string;
  /** `YYYY-MM-DD`: from this day on. */
  after?: string;
  /** `YYYY-MM-DD`: before this day. */
  before?: string;
  hasAttachment?: boolean;
  label?: string;
}
export interface MailSummary {
  ref: MailThreadRef;
  from: string;
  to: string[];
  date: number;
  subject: string;
  snippet: string;
  hasAttachment: boolean;
  /** The provider holds it as sent from this account, whatever its From line says. */
  sent: boolean;
}
export type Proof = 'pass' | 'fail' | 'none';
export interface MailAttachment {
  id: string;
  name: string;
  mediaType: string;
  size: number;
  /** A picture that stands in the text, as the one of a signature does, and was not put beside it as a file. */
  isInline?: true;
}
export interface MailMessage extends MailSummary {
  cc: string[];
  replyTo?: string;
  /** The same as addresses alone: what stands beside them in `replyTo` is a stranger's, and could hide one. */
  answersTo?: string[];
  text: string;
  quoted: string | null;
  attachments: MailAttachment[];
  /** Of a mail of a list: how that calls itself, and whether there is a safe way to leave it (R-632). */
  list?: { name: string; canLeave: boolean };
  notes: { hiddenTextRemoved: number; remoteImages: number; masked: number; authenticated: Proof };
}
export interface SampleItem {
  text: string;
  at: number;
  conversation: string;
  recipients: Handle[];
  reply: boolean;
}

/** An address with the name that stood before it. */
export interface Named {
  handle: Handle;
  name: string | null;
}
/** The lines of a mail that code reads, as its provider gave them, with every encoding undone. */
export interface Head {
  id: string;
  threadId: string;
  date: number;
  from: Named | null;
  /** What stood in From when it is no address, for the owner to read. */
  fromText: string;
  to: Named[];
  cc: Named[];
  replyTo: Named[];
  subject: string;
  snippet: string;
  hasAttachment: boolean;
  sent: boolean;
  draft: boolean;
  /** In the bin or among what the provider holds to be spam. */
  away: boolean;
  /** Among what it holds to be spam. */
  spam: boolean;
  /** As the provider names them. */
  labels: string[];
  /** Written by a program: a list, an answer of an absence, a report. */
  automatic: boolean;
  authenticated: Proof;
  /**
   * Of a provider whose ids do not last: what tells the same mail from another one when all have new ids. It names nothing
   * else, as a sender chooses the first word of it.
   */
  sameAs?: string;
  /** In its place for a mail that has no `Message-ID`: two that agree in it look the same, and can still be two. */
  alike?: string;
}
export interface Body {
  html: string | null;
  text: string | null;
  /** Something was too large to be read, so that this is not all of it. */
  cut: boolean;
}
/** The one address at which a list is left. Whoever has it can do that, so it goes nowhere but into the one request. */
export interface Leaving {
  url: string;
  host: string;
  /** Whether the host belongs to the domain that signed for the sender. The sender can name any other one. */
  isSenders: boolean;
  /** Of the address, for whatever is kept. */
  digest: string;
}
export interface ListFacts {
  /** As the sender writes it. */
  name: string;
  /** Of the identifier in brackets, when there is one unambiguous List-ID. */
  listIdDigest: string | null;
  /** Null: there is no safe way. */
  leave: Leaving | null;
}
export interface Whole extends Head {
  /** Message-ID on an outgoing message. Only for matching copies in the owner's sent mail. */
  internetId?: string;
  body: Body;
  /** Of a mail of a list. */
  list?: ListFacts;
  attachments: MailAttachment[];
  /** Where the provider itself shows it, when it says so. */
  link?: string;
}

/** A mail with the facts of its files, for whoever looks for a file. No text of it was read. */
export interface Filed extends Head {
  attachments: MailAttachment[];
}

/** What a provider says of the mailbox itself. */
export interface Profile {
  address: string;
  /** Every address from which the owner sends there, that one included. */
  own: string[];
  /** The name of the owner that it keeps for what they send. */
  name?: string;
}
/** How a mail is called by the mails that answer it, without the brackets. */
export interface Linked {
  id: string | null;
  /** Those before it in its thread, the first one first. */
  references: string[];
}
/** Where one mail lies now, for whoever is to move it or to set its labels. */
export interface Standing extends Pick<Head, 'from' | 'subject' | 'threadId' | 'draft'> {
  /** `archive`: out of the inbox and kept. `bin`: in the Trash. `elsewhere`: in another folder or among spam. */
  place: 'inbox' | 'archive' | 'bin' | 'elsewhere';
  /** When a move names its destination by the mailbox's own folder id. */
  folders?: { inbox: string; archive: string; bin: string };
  /** The owner's own, by their names. Null when the provider did not show the list. */
  labels: string[] | null;
  /** Gmail's ids by lower-case name, from the same directory that gave the mail its labels. */
  labelIds?: ReadonlyMap<string, string>;
  /** Of the state that was read, for a provider that takes a change only while it still holds. */
  tag?: string;
}
/** What came since a position. `lost`: the provider does not know the position any more. */
export type Changes = { lost: true } | { lost: false; ids: string[]; position: string };

/**
 * One provider, read only. Each call gets the credentials of one piece of work and keeps nothing of them. There is no
 * method here that changes anything at a provider: what sends stands in `post/`, and what moves a mail in `change/`.
 */
export interface MailBackend {
  id: 'gmail' | 'graph' | 'imap';
  profile(c: Credentials): Promise<Profile>;
  /** The newest that match, newest first. */
  search(c: Credentials, q: MailQuery, limit: number): Promise<Head[]>;
  /** The newest with a file that match, with what is known of their files. Neither a text nor a file is read. */
  files(c: Credentials, q: MailQuery, limit: number): Promise<Filed[]>;
  /** The same of one mail. `not_found` as for `message`. */
  filed(c: Credentials, id: string): Promise<Filed>;
  /** `not_found` for an id that this mailbox does not hold. */
  message(c: Credentials, id: string): Promise<Whole>;
  /** Confirm a batch on one connection, reporting each answer as it arrives. */
  originals?(
    c: Credentials,
    ids: readonly string[],
    found: (id: string, m: Whole | null) => void,
  ): Promise<void>;
  /** The headers that match a sender, following the provider's pages. Check the exact address before use. */
  fromHeads(c: Credentials, from: string, since: number): AsyncIterable<Head>;
  /** The newest page of a thread, oldest first, ending before the named mail when given. */
  thread(c: Credentials, id: string, limit: number, before?: string): Promise<Whole[]>;
  attachment(c: Credentials, messageId: string, attachmentId: string, maxBytes: number): Promise<Uint8Array>;
  /** Sent mails since then, newest first, page by page. Headers alone. */
  sentHeads(c: Credentials, since: number, limit: number): AsyncIterable<Head>;
  /** What was sent to this address since then, whoever else got it, newest first. Headers alone. */
  sentTo(c: Credentials, address: string, since: number, limit: number): Promise<Head[]>;
  /** How many mails were sent since then, counted to `most` and no further. No header is read. */
  sentCount(c: Credentials, since: number, most: number): Promise<number>;
  /** `not_found` for an id that this mailbox does not hold. */
  standing(c: Credentials, id: string): Promise<Standing>;
  /** The lines of a mail that an answer to it needs. */
  linked(c: Credentials, id: string): Promise<Linked>;
  /** The one among what was sent since then that has this mark of ours, or null. A mail that is only like it is none. */
  sentBy(c: Credentials, mark: string, since: number): Promise<Pick<Head, 'id' | 'threadId'> | null>;
  /** The newest that this address wrote to the account. */
  newestFrom(c: Credentials, address: string, since: number): Promise<Head | null>;
  /** The newest subject in the inbox, for the proof of a connection. */
  newestInInbox(c: Credentials): Promise<Head | null>;
  /** The block that the provider keeps for this account, as HTML, or null when it keeps none that a program may read. */
  signature(c: Credentials, address: string): Promise<string | null>;
  /** The position of now, from which `changes` begins. */
  position(c: Credentials): Promise<string>;
  changes(c: Credentials, position: string): Promise<Changes>;
  /** The ids of what came into the inbox since then, for a position that is lost. */
  inboxSince(c: Credentials, since: number, limit: number): Promise<{ ids: string[]; all: boolean }>;
  /**
   * For a provider that gives a mail a new id when it is moved: goes through all folders once and says of each of these where
   * it lies now. Without a Message-ID every live candidate counts. What it finds before it breaks off is
   * said as well. False when it could not see every folder: then nobody knows of the others whether they are gone.
   */
  moved?(c: Credentials, all: readonly Lost[], found: Found): Promise<boolean>;
}
/** A mail that is not where it was: the time that its provider gave it, and what else tells it. */
export interface Lost {
  date: number;
  isIt: (h: Head) => boolean;
}
export type Found = (which: Lost, m: Whole) => void;

/** `accounts.config` of a mail account, beside `connection`. */
export interface MailConfig {
  backend: MailBackend['id'];
  address?: string;
  ownAddresses?: string[];
  /** As the provider writes it before the address of what the owner sends. */
  name?: string;
  /** The sign-in under which these three were read (`signInOf`). Under another one, or without it, they may be somebody else's. */
  readUnder?: string;
  use: 'read';
  pollSeconds: number;
}
export type MailAccount = Account & { mail: MailConfig };
