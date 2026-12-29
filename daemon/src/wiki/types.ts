import type { Labels, WikiKind, WikiPageKind } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';

export type { WikiKind, WikiPageKind } from '@xinu/proto';
export type { Reader } from '../engine/rows.ts';

/** The parts of a page, by its kind, in the order in which they stand. */
export const SECTIONS: Readonly<Record<WikiPageKind, readonly string[]>> = {
  person: ['who', 'working with them', 'history', 'open'],
  company: ['what it does', 'people', 'history', 'open'],
  project: ['status', 'decisions', 'history', 'open'],
};
export const OPEN = 'open';
/** Where a line goes that holds no more, and one for which the page has no room. */
export const HISTORY = 'history';
/** Of what holds now. The history of a page has no end, and a model is shown the newest of it. */
export const MOST_LINES = 24;
export const MOST_HISTORY = 24;
export const MOST_LINE = 200;
export const MOST_SOURCES = 3;
export const MOST_ALIASES = 5;
export const MOST_TITLE = 120;

/** What one call is sent of one source, and what is read of it in all: the rest of a longer one is told and not read. */
export const MOST_PIECE = 12_000;
export const MOST_STORED = 48_000;

/** One allowance for each date of the owner, for both spaces (rule 16). */
export const NIGHT_CALLS = 20;
export const NIGHT_MICRO = 100_000;
/** How far back the first look goes, and how many days one night reads. */
export const FIRST_DAYS = 30;
export const MOST_DAYS = 31;

/** What the owner does themselves, and that needs no account. They come with the first signature. */
export const OWN_KINDS: readonly WikiKind[] = ['added', 'said', 'found'];
export const FEED_KINDS = ['mail', 'slack', 'telegram', 'text', 'event'] as const;
export type FeedKind = (typeof FEED_KINDS)[number];
export const isFeedKind = (kind: string): kind is FeedKind => FEED_KINDS.some((k) => k === kind);

export type PageState = 'candidate' | 'live' | 'closed';
export interface Page {
  id: string;
  space: string;
  kind: WikiPageKind;
  /** Of a person: their id in `entities`. */
  anchor: string | null;
  title: string;
  /** Of a company: its mail domains. */
  aliases: string[];
  rev: number;
  state: PageState;
  writtenAt: number | null;
}
export interface Source {
  id: string;
  space: string;
  kind: WikiKind;
  account: string | null;
  binding: string | null;
  ref: SourceRef | null;
  title: string | null;
  blob: string | null;
  text: string | null;
  at: number;
  byOwner: boolean;
  by: string | null;
  textDigest: string | null;
  labels: Labels;
  state: 'present' | 'gone' | 'refused' | 'blocked' | 'fetching';
}
/** Where a source came from. `with`: addresses of the others in it, as `kind:value`. */
export interface SourceRef {
  /** As its feed names it. */
  item?: string;
  /** Messages of our own chats. */
  from?: string[];
  /** The addresses that the owner gave. */
  urls?: string[];
  with?: string[];
}
export interface Line {
  id: string;
  pageId: string;
  section: string;
  n: number;
  text: string;
  sources: string[];
  writtenRev: number;
  byOwner: boolean;
  against: string | null;
  at: number;
}

/** What a model may ask for on a page, and nothing else. */
export interface PageDraft {
  add: { section: string; text: string; sources: string[]; against?: string | null }[];
  drop: { line: string; by: number }[];
}
/** The signed setting of a space. */
export interface Switch {
  kinds: WikiKind[];
  /** Of the signature that counts now: whoever began under another one throws its work away (rule 2). */
  id: string;
  at: number;
}
export type ReadSwitch = (r: Reader, space: string) => Switch | null;
