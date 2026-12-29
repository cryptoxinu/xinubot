import type { Labels } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import type { Under } from '../../connectors/shared/account-work.ts';
import type { Handle } from '../../connectors/shared/handles.ts';
import type { FeedKind, Source, SourceRef } from '../types.ts';

export interface Somebody {
  handle: Handle;
  name: string | null;
}
/** One thing that somebody wrote, or an event. It has one writer. */
export interface FeedItem {
  /** Names it for good among all of its account. */
  item: string;
  ref: SourceRef;
  at: number;
  /** Null: the owner wrote it. Undefined: nobody did, as with an event. */
  by: Somebody | null | undefined;
  /** To whom the owner wrote it, or who was there. Of what somebody else wrote only the writer counts. */
  people: readonly Somebody[];
  /** Whether what the owner wrote here may begin a page of the people that it went to. */
  begins: boolean;
  /** Where the name of a project is looked for. */
  said: string;
  /** What is shown of it in lists. Kept only of what our own code has worded. */
  title?: string;
  labels: Labels;
}
export interface FeedDay {
  items: FeedItem[];
  /** There can be more than was given. */
  isCut: boolean;
}
export type FeedText = { text: string; title?: string } | 'gone' | 'refused';

/** One and the same object for all the days of an account that one night reads. */
export interface Look {
  /** The last of these days. */
  last: string;
  /** Of the owner: where a day of theirs begins. */
  zone: string;
  /** Whether a page is there, or may come, for whoever has this address. */
  hasPage: (h: Handle) => boolean;
}

/** One kind of account that the wiki reads (L38c). It reads alone: no model, and no address in a text is opened. */
export interface WikiFeed {
  kind: FeedKind;
  /** It puts a whole day into one source, so a day is read once it has ended. */
  wholeDays?: true;
  accounts(space: string): Account[];
  /** What was written on one day of the owner. */
  scan(a: Account, day: string, under: Under, look: Look): Promise<FeedDay>;
  read(a: Account, s: Source, under: Under): Promise<FeedText>;
}
