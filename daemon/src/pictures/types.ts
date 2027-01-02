import type { Labels } from '@xinu/proto';
import type { ContextPolicy, ModelRef, Skipped } from '../models/types.ts';
import type { RedactKind } from '../ports.ts';

/** What a model gets of a picture: a JPEG that Xinu Host has drawn, never the bytes that came. */
export interface ModelCopy {
  blob: string;
  width: number;
  height: number;
}

/** What code has made of one picture, or of one page of a PDF. */
export interface PictureNote {
  blob: string;
  /** 0: the picture itself. */
  page: number;
  /** Every word that was read on the host, with a mark in the place of each secret. */
  text: string;
  /**
   * Whether the reader that takes its time has read it. The quick one misses words, a card number among them, so after it
   * alone the picture counts as not read: nobody gets a copy, and it is read again.
   */
  careful: boolean;
  /** Of 100: how sure the reader was, and how much of the picture the words take. */
  confidence: number;
  coverage: number;
  /** The kinds of secrets that stood in it. With one, no model gets to see it. */
  hides: readonly RedactKind[];
  /** Absent while only its words were wanted. */
  copy?: ModelCopy;
  /** As the camera wrote it. */
  takenAt?: string;
  /** Of the PDF. */
  pages?: number;
  /** Why it can never be read. */
  fault?: 'invalid_file' | 'too_large';
}

/** What became of a picture in one space. The last three say why no model looked at it. */
export type PictureState = 'new' | 'words' | 'shown' | 'described' | 'no_model' | 'not_allowed' | 'day_limit';

/** Whom the owner chose to look at pictures. */
export interface ChosenEyes {
  /** Those that can be asked now, in the order of the choice. */
  chain: ModelRef[];
  /** The others, and why not. */
  passed: Skipped[];
}
/** The conversation that a picture is looked at in. */
export interface PicturePlace {
  threadId: string;
  space: string;
  runId: string;
}
/** One look at a picture that passes: who asks what, and the labels that the picture brings. */
export interface Glimpse extends PicturePlace {
  bot: string;
  stepId: string;
  question: string;
  labels: Labels;
  signal: AbortSignal;
}
/** A picture as a conversation has it, with the labels that it has there. */
export interface PlacedPicture {
  blob: string;
  labels: Labels;
}

export interface Pictures {
  /** Makes the copy when there is none. Throws `policy_blocked` for a picture that no model may see. */
  modelCopy(blob: string, page?: number): Promise<ModelCopy>;
  /** Waits a while for the reading. `pending`: it goes on, and nobody waits any longer. */
  note(blob: string, page?: number): Promise<PictureNote | { pending: true }>;
  /** The models that could look at a picture now: what the owner chose for pictures, then the cheapest. */
  seeing(
    policy: ContextPolicy,
    at: { bot: string; threadId: string; space: string },
  ): Promise<ModelRef[] | { none: 'no_model' | 'not_allowed' }>;
  /**
   * The models that the owner chose for pictures before the one that is to answer. Null: none, or that one itself. The
   * choice holds for a plan too, which would otherwise look for itself.
   */
  chosen(
    policy: ContextPolicy,
    at: { bot: string; threadId: string; space: string },
    answering: ModelRef,
  ): ChosenEyes | null;
  /**
   * What stands in the place of a picture from the second request on. `threadId`: the conversation, whose own words about
   * the picture are told as well.
   */
  attachmentNote(blob: string, threadId?: string): string;

  /**
   * Reads new pictures before a request, and gives those that a model has to see. The others are ready to stand there as
   * their words. Never throws: what could not be read in time says so in its note.
   */
  admit(pictures: readonly PlacedPicture[], at: PicturePlace, signal: AbortSignal): Promise<Set<string>>;
  /** Takes room of the day for pictures that a model is about to see, and gives those for which there is some. */
  claim(blobs: readonly string[], at: PicturePlace, kind: 'turn' | 'reader'): Set<string>;
  /**
   * A request of this run with these pictures goes out. Each sending counts, also the second to another model and the one
   * after a crash. `blobs`: the pictures, or their copies. Never throws.
   */
  sent(runId: string, blobs: readonly string[]): void;
  /** What a model said of a picture. `shown`: it was the one that answers in the conversation. */
  described(blob: string, at: PicturePlace, o: { state: PictureState; text?: string; by?: ModelRef }): void;
  /** What another model has said of it for this run, which a crash has not taken. */
  isDescribed(blob: string, at: PicturePlace): boolean;
  /** The words of the pages of a scan that were read, by the number of the page. */
  pageTexts(blob: string, at: Pick<PicturePlace, 'threadId' | 'space'>): Record<number, string>;
  /**
   * Has a model look once at a picture that is kept nowhere: it is in memory until the answer is there, and only its look is
   * counted. `none`: why nobody looked.
   */
  glimpse(jpeg: Uint8Array, at: Glimpse): Promise<{ text: string; by: string } | { none: string }>;
  /** The bytes of the copy, for the one place that sends them. `blob`: the picture, or the copy itself. */
  open(blob: string): Promise<{ bytes: Uint8Array; mediaType: string }>;
}

declare module '../host.ts' {
  interface PortMap {
    /** L48. Without it a picture is a file that nobody reads. */
    pictures: Pictures;
  }
}

/** A new way of making copies makes them all anew. */
export const COPY_VERSION = 1;
/** Pictures of one request, for every model that says nothing else. */
export const PER_REQUEST = 5;
/** Times that a model sees a picture in one day, for each space (rule 25). */
export const PER_DAY = 40;
/** Pages of one scan, and how many are read before the owner is told how far it is. */
export const SCAN_PAGES = 100;
export const SCAN_BATCH = 10;
