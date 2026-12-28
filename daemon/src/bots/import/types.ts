import type { JsonObject } from '@xinu/proto';

export type Outcome = 'proposed' | 'unchanged' | 'skipped';
export type SkipReason =
  | 'sensitive_path'
  | 'secret_only'
  | 'unsupported_format'
  | 'unsupported_schedule'
  | 'too_large'
  | 'link'
  | 'binary'
  | 'unreadable'
  | 'invalid'
  | 'duplicate'
  | 'over_limit'
  | 'empty'
  | 'other_space'
  | 'previously_rejected'
  | 'forgotten'
  | 'not_converted'
  /** It is not what the owner has looked at in the list, or came after it. */
  | 'changed'
  /** The import ended before it: the disk was full, or the owner stopped it. */
  | 'not_reached';
export type SourceKind =
  | 'identity'
  | 'bot_file'
  | 'instructions'
  | 'owner_profile'
  | 'core_memory'
  | 'dated_note'
  | 'people'
  | 'note'
  | 'skill'
  | 'schedule'
  | 'conversation'
  | 'pasted'
  | 'other';
/** A conversation that a note names: its short key with any aliases, and the name to remove on purge. */
export type NamedChat = [chat: string, name: string];
/** How many files a grouped report names before the summary line. */
export const MOST_FILE_NAMES = 200;
export interface ReportItem {
  /** Below the folder that was given, or below the archive. */
  source: string;
  part?: string;
  kind: SourceKind;
  outcome: Outcome;
  /** What it would become: a bot, a thing known, a note, a task, a routine, or who somebody is. */
  as?: 'bot' | 'fact' | 'note' | 'task' | 'routine' | 'person' | 'conversation';
  target?: string;
  proposalId?: string;
  reason?: SkipReason;
  notes: string[];
  /** It stands for so many files of the folder that is its source, all with the same end. */
  files?: number;
  /** The conversations that its notes name. */
  chats?: NamedChat[];
  /** The conversations of the file. `of`: of each file, including those in the summary, in order. */
  talks?: Talks;
  of?: Talks[];
}
/**
 * The conversations that a file holds, each by the short names under which a purge remembers it. Once all of them were
 * removed the report does not name the file any more. `many`: more than are written down here.
 * An unresolved branch has no key. Its non-hex entry can never match a purge, even when every
 * verified conversation in the same file is gone.
 */
export type Talks = string[] | 'many';
export const UNRESOLVED = 'unresolved';
/** Old conversations (R-518). The first import only counts them, and the second one keeps them. */
export interface ChatSum {
  /** Those that are there, without the ones that were left out. */
  count: number;
  from?: number;
  to?: number;
  /** Kept by this import, new or with more in it than before. */
  kept: number;
  messages: number;
  /** Text of the system, calls of tools and what they gave, attachments, and what nobody knows the speaker of. */
  dropped: number;
  /** The oldest ones, beyond what may come over. */
  leftOut: number;
  /** So many have changed, gone on or come since they were counted. A new import of the folder brings that. */
  since?: number;
  /** Nothing else is missing, so the same tap once more would bring nothing. */
  needsFolder?: true;
}
/** What the card says that was found, one number for each kind. */
export interface FoundCounts {
  bots: number;
  known: number;
  tasks: number;
  routines: number;
  conversations: number;
  notRead: number;
}
export interface ImportReport {
  importId: string;
  startedAt: number;
  dryRun: boolean;
  partial: boolean;
  space: string;
  files: number;
  items: ReportItem[];
  totals: Record<Outcome, number>;
  bySkip: Partial<Record<SkipReason, number>>;
  found: FoundCounts;
  chats?: ChatSum;
  /** For a report predating per-file marks, all conversation keys attributable to the import. */
  earlierKeys?: string[];
  /** The card with this report as a file. */
  card?: string;
  /** Why an import that had asked for something could not go on. */
  error?: string;
  message?: string;
}
export const asJson = (r: ImportReport): JsonObject => r as unknown as JsonObject;

/** A file, or a folder that is not looked into. */
export interface Entry {
  /** With `/` between its parts; a folder ends with one. */
  path: string;
  size: number;
  /** Then nobody opens it. */
  fault?: SkipReason;
  notes: string[];
  /** When it was last written, where the disk says so. */
  at?: number;
}
/** What the owner pointed at. Nothing in it is changed, started or followed. */
export interface Source {
  /** The name of the folder, for a bot that has no other. */
  name: string;
  entries: readonly Entry[];
  /** Where it lies, or the digest of the archive. Two assistants can each have a file with the same path in them. */
  at?: string;
  /** Throws `Unread`. */
  read(path: string): Promise<Uint8Array>;
}
/** Stops the import where it is, with what it has done so far. */
export class Ended extends Error {}
export const whyEnded = (e: unknown): string =>
  e instanceof Ended ? 'you stopped the import' : 'the disk has too little room';
export class Unread extends Error {
  readonly reason: SkipReason;
  constructor(reason: SkipReason, why: string) {
    super(why);
    this.name = 'Unread';
    this.reason = reason;
  }
}
