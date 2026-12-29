import type { ErrorCode, JsonObject, Labels, PageArea, RedactPage, RedactPlace } from '@xinu/proto';
import type { NewFile } from '../documents/make/spec.ts';
import type { Beside } from '../documents/pdf/beside.ts';
import type { Unsure } from '../documents/pdf/laid.ts';
import type { OwnersWord } from '../documents/signed.ts';
import type { Change } from '../documents/work.ts';

export type JobKind =
  | 'pdf.pages'
  | 'pdf.ocr'
  | 'pdf.to_images'
  | 'pdf.compare'
  | 'pdf.redact'
  | 'pdf.to_word'
  | 'pdf.to_workbook';
/** Kinds whose result is a draft, whatever its checks say (rule 27). */
export const DRAFTS: readonly JobKind[] = ['pdf.to_word', 'pdf.to_workbook'];

/** What has to go: words, or a place on a page from 1, as left, top, right and bottom from 0 to 1 of the page as it is seen. */
export type Gone = { text: string } | { page: number; rect: [number, number, number, number] };

export type JobOptions =
  | {
      kind: 'pdf.pages';
      take: { input: number; pages: string; rotate?: 0 | 90 | 180 | 270 }[];
      /** The owner's word on a file that looks signed (R-548). */
      signed?: OwnersWord;
    }
  | { kind: 'pdf.ocr'; languages?: string[] }
  | { kind: 'pdf.to_images'; pages: string; maxEdge: number }
  | { kind: 'pdf.compare' }
  | { kind: 'pdf.redact'; targets: Gone[]; searchable?: boolean }
  | { kind: 'pdf.to_word' }
  | { kind: 'pdf.to_workbook' };
export type OptionsOf<K extends JobKind> = Extract<JobOptions, { kind: K }>;

export type JobState =
  'queued' | 'running' | 'review' | 'stopping' | 'done' | 'declined' | 'failed' | 'cancelled' | 'unknown';

/** `ok` is null when it could not run. */
export interface Check {
  name: string;
  ok: boolean | null;
  detail?: string;
}
export const WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const WORKBOOK = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export type MediaType = 'application/pdf' | 'image/png' | typeof WORD | typeof WORKBOOK;
/** A file that was given out, by its bytes. `card`: the one that shows it. */
export interface Output {
  blob: string;
  name: string;
  sha256: string;
  mediaType: MediaType;
  pages?: number;
  /** What in it leads outside by itself as soon as somebody opens it. To save it anywhere asks the owner, who is told. */
  leadsOut?: string[];
  /** What its card says beside its name. */
  note?: string;
  card?: string;
}
export interface JobFault {
  code: ErrorCode;
  message: string;
}

/** One file of a job, copied into its folder. */
export interface Input {
  /** As the bot has named it, without folders. */
  name: string;
  /** Its name in the folder of the job. */
  file: string;
  tag: string;
}
/** What a kind has made, in the folder of its job. `sha256`: of the bytes that its checks have looked at. */
export interface MadeFile {
  /** For the owner. */
  name: string;
  /** In the folder. */
  file: string;
  sha256: string;
  mediaType: Output['mediaType'];
  pages?: number;
  leadsOut?: string[];
  note?: string;
}

/** One place that is to be blacked out. Pages from 1. */
export type Place = RedactPlace;
/** What a blacking out waits for: the word of the owner on exactly this list (rule 22). */
export interface Review {
  /** Of the file, the places and how the new file is made. */
  digest: string;
  places: Place[];
  pages: RedactPage[];
  /** Pages on which something was found whose place nobody can tell. */
  look: number[];
  /** Places that the owner has taken off the list. */
  spared?: Place[];
  isAgreed?: true;
  /** When the owner said so. From then on the job goes on by itself, also when nobody asks for it any more. */
  answeredAt?: number;
  card?: string;
}
/** A file that the owner works on in a program of their own (rule 28). */
export interface Handoff {
  app?: 'acrobat' | 'office';
  why?: string;
  /** The source, for the card. */
  blob: string;
  returned?: { blob: string; name: string };
  answeredAt?: number;
  /** The daemon was gone in the middle of the look at it. It is not looked at a second time. */
  wasEnded?: true;
  card?: string;
}
/** What a kind has found and the owner has to look at before anything is made. */
export interface Found {
  places: Place[];
  look: number[];
  /** A picture of each page, in the folder. */
  drawn: Pick<MadeFile, 'file' | 'sha256'>[];
}
export interface Made {
  files: MadeFile[];
  checks: Check[];
  report?: JsonObject;
  /** Pictures that the report names by their digests. */
  pictures?: Pick<MadeFile, 'file' | 'sha256'>[];
  /** For whoever gets the result: what was left out of it, and what to look at. */
  notes?: string[];
}

/** The progress line while a step runs, by how many of its pages are ready. */
export type Says = string | ((done: number) => string);
/** `what` as "Drawing page". `from`: the pages that earlier steps have done. */
export const counting =
  (what: string, all: number, from = 0): Says =>
  (done) =>
    `${what} ${Math.min(from + done + 1, all)} of ${all}`;

export interface DocsAsk {
  op: 'render' | 'read' | 'ocr' | 'print' | 'rebuild';
  files: string[];
  pages?: { file: number; page: number; turn?: number; areas?: PageArea[] }[];
  /** `read` says where each word stands. */
  places?: boolean;
  dpi?: number;
  edge?: number;
  form?: 'raw' | 'png';
  languages?: string[];
}
/** What a kind may use. It has the folder of its job and nothing else, and every step ends with the signal. */
export interface JobWork<K extends JobKind = JobKind> {
  options: OptionsOf<K>;
  inputs: readonly Input[];
  folder: string;
  signal: AbortSignal;
  /** The most pages of all its files together, from its row. */
  maxPages: number;
  /** One step of the worker of Xinu Host. Gives the folder with what it has made. */
  docs(says: Says, ask: DocsAsk): Promise<string>;
  /** Puts a file into the folder of the job, for the worker to read. Gives its digest. */
  put(name: string, bytes: Uint8Array): Promise<string>;
  /**
   * The daemon's own writer, in a process of its own. Then another process checks its work: `problem` is what it found
   * wrong, and `answer` what it says beside that. `source`: a file in the folder in the place of the inputs.
   */
  write(
    change: Change,
    source?: string,
  ): Promise<{ bytes: Buffer; notes: string[]; problem: string | null; answer: JsonObject }>;
  /** The text of each page as the daemon's own reader has it. */
  texts(input: Input): Promise<string[]>;
  /** The same of a file that a step has made. Its pages do not count against the limit. */
  textsOf(file: string): Promise<string[]>;
  /** Of a file that the owner gave back: what it holds beside its pages, found by a process of its own. */
  beside(file: string, gone: readonly string[]): Promise<Beside>;
  /** Pages of the same, of `count`, on which something may lie under something else. */
  laid(file: string, count: number): Promise<Unsure[]>;
  /** A new file with each picture of the same alone on a page, and how many there are. */
  picturesOf(file: string): Promise<{ file: string; count: number }>;
  /** Whether somebody has signed it digitally. */
  isSigned(input: Input): Promise<boolean>;
  /** A new document of the makers that every tool uses, read back by a second process. */
  build(file: NewFile): Promise<Buffer>;
  /** The list on which the owner has said that these are all. Without it a blacking out only looks for places. */
  agreed?: readonly Place[];
  /** What the owner has taken off that list: it stays readable. */
  spared?: readonly Place[];
}

export interface JobRow {
  id: string;
  threadId: string;
  runId: string;
  bot: string;
  space: string;
  kind: JobKind;
  route: 'library' | 'owner';
  state: JobState;
  draft: boolean;
  labels: Labels;
  /** `tries`: how often a daemon was gone in the middle of it. */
  args: { options: JobOptions; inputs: { name: string; tag: string }[]; tries?: number };
  checks: Check[];
  outputs: Output[];
  report?: JsonObject;
  review?: Review;
  handoff?: Handoff;
  notes: string[];
  fault: JobFault | null;
  isGiving: boolean;
  /** It is over, and it was a file that the owner gave back. */
  isReturned?: true;
  endedAt: number | null;
  createdAt: number;
}
export const isOver = ({ endedAt }: Pick<JobRow, 'endedAt'>): boolean => endedAt !== null;
/** Whether it is not over and nobody is at it: it waits for the owner, for the Mac, or for the daemon that comes next. */
export const isResting = ({ state }: Pick<JobRow, 'state'>): boolean =>
  state === 'review' || state === 'queued';
/** Whether the owner has had the word on it. */
export const isAnswered = ({ review, handoff }: Pick<JobRow, 'review' | 'handoff'>): boolean =>
  review?.isAgreed === true || handoff?.returned !== undefined;
