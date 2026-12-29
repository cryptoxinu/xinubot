import type { Labels, LookedLimit } from '@xinu/proto';

/** `scan`: a PDF or a picture of which its place knows no text. */
export const FILE_KINDS = [
  ...(['pdf', 'document', 'sheet', 'slides', 'picture', 'scan', 'archive', 'other'] as const),
] as const;
export type FileKind = (typeof FILE_KINDS)[number];

/** What the model writes from the owner's words. */
export interface FindQuery {
  words: string[];
  phrase?: string;
  kinds?: FileKind[];
  /** Days, and both belong to the range. */
  from?: string;
  to?: string;
  /** A sender, an author, or the site that it came from. */
  who?: string;
  /** The owner's own words, for the record of what was picked for them. */
  about?: string;
}
/** A query that was looked at (`query.ts`). */
export interface Asked {
  words: string[];
  /** The same words as they were written, with their accents, for a service that has a search of its own. */
  said: string[];
  phrase?: string;
  kinds: FileKind[];
  /** The days as they were written, for a service that is asked for days. */
  days: { from?: string; to?: string };
  /** The same as moments in the zone of the owner. */
  from?: number;
  until?: number;
  who?: string;
  about: string;
}

/** For whom is searched. Everything of it comes from the row of the run and nothing from a model. */
export interface Asker {
  runId: string;
  threadId: string;
  bot: string;
  space: string;
  /** Of a run that another bot asked for: that bot. */
  askedBy: string | null;
}

export type SourceError = 'offline' | 'no_permission' | 'needs_sign_in' | 'timed_out';
export interface SourceAnswer {
  hits: SourceHit[];
  /** There were more than the limit. */
  truncated: boolean;
  /** `none`: this place cannot be searched now. */
  coverage: 'content' | 'names_only' | 'none';
  /** What nobody could find there by its text, as far as it applies to this place (rule 19). */
  limits?: LookedLimit[];
  error?: SourceError;
}
/** What a place knows of a file without opening it. Every text in it is one from outside. */
export interface SourceHit {
  /** Bound to the account or the folder: an id of its file, or of a message and an attachment. Never a path of a model. */
  ref: string;
  name: string;
  /** By the system's or the service's own type of the file, not by its name. */
  kind: FileKind;
  size: number;
  dates: { made?: number; changed?: number; received?: number; sent?: number };
  folder?: string;
  version?: string;
  matched: ('name' | 'content')[];
  /** Its place asked for every word and says that the file holds them all. */
  holdsAll?: boolean;
  who?: string;
  sharedBy?: string;
  digest?: string;
  notDownloaded?: boolean;
  /** The one file that two sources tell of has the same here. */
  place?: string;
  /** When a bot last used it. */
  usedAt?: number;
  /** What is known of the file already. Without it the labels of its source count. */
  labels?: Labels;
}
/** What a source says of a file just before it is taken. */
export interface Checked {
  version?: string;
  digest?: string;
  size: number;
  /** What the card shows of it, for one that has changed since the card was drawn. */
  name?: string;
  changedAt?: number;
  notDownloaded?: boolean;
}

/** `expected`: what `check` has just said. Of a file that is another one by now nothing is kept, and `conflict` is thrown. */
export interface Fetching {
  maxBytes: number;
  signal: AbortSignal;
  expected: Checked;
}
export interface Fetched {
  blob: string;
  labels: Labels;
  /** Only when what came is of another form than what lies there: a page made of a document of a service. */
  name?: string;
}

/** A file in an account with files, as `source` of the tools for sheets and texts names it. */
export interface OnlineAt {
  account: string;
  fileId: string;
}
/** One place with files, for one search. A lane that brings another place adds a source and nothing else. */
export interface FileSource {
  mac?: { id: string; seenAt: number; selection: string };
  /** As `mail:<account>`. */
  id: string;
  /** In the owner's words. */
  label: string;
  space: string;
  /** What everything that it tells is marked with. */
  labels: Labels;
  /** Of a place that is an account: its id. What it did not answer is asked nowhere else (L16). */
  account?: string;
  search(q: Asked, o: { limit: number; signal: AbortSignal }): Promise<SourceAnswer>;
  /** Again at the pick: whether this file is still there and may still be had. */
  check(ref: string, signal: AbortSignal): Promise<Checked | 'gone' | 'not_allowed'>;
  /** Of a place on this Mac: where the file lies, for the tools that read it there. */
  pathOf?(ref: string): string;
  /** Of an account with files: what the tools for sheets and texts call this file, to read and to change it there. */
  onlineOf?(ref: string): OnlineAt;
  /** The bytes, as a stored file. Only after a pick of the owner. */
  fetch(ref: string, o: Fetching): Promise<Fetched>;
}

export type Why = 'name' | 'content' | 'kind' | 'date' | 'who' | 'picked_before' | 'used_before';
export type LookedState =
  'searched' | 'offline' | 'no_permission' | 'needs_sign_in' | 'not_covered' | 'timed_out' | 'other_space';
/** One place, and what happened there. */
export interface Looked {
  mac?: FileSource['mac'];
  source: string;
  label: string;
  state: LookedState;
  found: number;
  /** It was searched by the names alone. */
  namesOnly?: true;
  /** It had more than it gave. */
  cut?: true;
  limits?: LookedLimit[];
}

/** A hit with the source that gave it. */
export interface Found extends SourceHit {
  source: FileSource;
}
/** What the owner once chose, as far as the ranking needs it. */
export interface PastPick {
  source: string;
  ref: string;
  digest?: string;
  words: readonly string[];
  at: number;
  /** The owner said "None of these" to it. */
  isNo?: boolean;
}
export interface Ranked {
  hit: Found;
  score: number;
  /** The score without what only its age brings. */
  fit: number;
  /** Its name holds all that was asked for. */
  isNamed: boolean;
  why: Why[];
  /** When the owner chose this very file for words like these. */
  chosenAt?: number;
}
/** The newest of the versions and copies of one file, and the others. */
export interface Group extends Ranked {
  others: Ranked[];
}
