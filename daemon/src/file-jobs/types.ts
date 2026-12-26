import type { ErrorCode, JsonObject, Labels } from '@xinu/proto';
import type { OwnersWord } from '../documents/signed.ts';
import type { Change } from '../documents/work.ts';

export type JobKind = 'pdf.pages' | 'pdf.ocr' | 'pdf.to_images' | 'pdf.compare';
/** Kinds that the plan names and that come with L50b. */
export type LaterKind = 'pdf.redact' | 'pdf.to_word' | 'pdf.to_workbook';

export type JobOptions =
  | {
      kind: 'pdf.pages';
      take: { input: number; pages: string; rotate?: 0 | 90 | 180 | 270 }[];
      /** The owner's word on a file that looks signed (R-548). */
      signed?: OwnersWord;
    }
  | { kind: 'pdf.ocr'; languages?: string[] }
  | { kind: 'pdf.to_images'; pages: string; maxEdge: number }
  | { kind: 'pdf.compare' };
export type OptionsOf<K extends JobKind> = Extract<JobOptions, { kind: K }>;

export type JobState =
  'queued' | 'running' | 'review' | 'stopping' | 'done' | 'declined' | 'failed' | 'cancelled' | 'unknown';

/** `ok` is null when it could not run. */
export interface Check {
  name: string;
  ok: boolean | null;
  detail?: string;
}
/** A file that was given out, by its bytes. `card`: the one that shows it. */
export interface Output {
  blob: string;
  name: string;
  sha256: string;
  mediaType: 'application/pdf' | 'image/png';
  pages?: number;
  /** What in it leads outside by itself as soon as somebody opens it. To save it anywhere asks the owner, who is told. */
  leadsOut?: string[];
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
  op: 'render' | 'read' | 'ocr' | 'print';
  files: string[];
  pages?: { file: number; page: number; turn?: number }[];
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
   * wrong, and `answer` what it says beside that.
   */
  write(
    change: Change,
  ): Promise<{ bytes: Buffer; notes: string[]; problem: string | null; answer: JsonObject }>;
  /** The text of each page as the daemon's own reader has it. */
  texts(input: Input): Promise<string[]>;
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
  args: { options: JobOptions; inputs: { name: string; tag: string }[] };
  checks: Check[];
  outputs: Output[];
  report?: JsonObject;
  notes: string[];
  fault: JobFault | null;
  isGiving: boolean;
  endedAt: number | null;
  createdAt: number;
}
export const isOver = ({ endedAt }: Pick<JobRow, 'endedAt'>): boolean => endedAt !== null;
