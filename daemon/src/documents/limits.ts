const MB = 1024 * 1024;

/** What one file may be, checked before anything is held in memory (L45, rule 2). */
export const LIMITS = {
  sentBytes: 50 * MB,
  placeBytes: 100 * MB,
  /** A file that is written here. The keeper of the files reads it back, and reads no larger one (`tools/files/hash.ts`). */
  madeBytes: 50 * MB,
  parts: 2_000,
  unpackedBytes: 400 * MB,
  /** Unpacked, for a file that is changed: its memory grows with it. */
  editBytes: 100 * MB,
  ratio: 200,
  xmlDepth: 64,
  /** One string, in characters. */
  text: MB,
  rangeCells: 2_000_000,
  pagePixels: 50_000_000,
  /** Cells with content that one call holds. More would pass the memory of the process. */
  cells: 5_000_000,
  columns: 16_384,
  rows: 1_048_576,
} as const;

/** What one parser process may use, measured from outside (L45, rule 1). */
export const PARSER_LIMITS = {
  timeoutMs: 30_000,
  cpuMs: 20_000,
  memoryBytes: 512 * MB,
  scratchBytes: 1024 * MB,
  /** What it may answer. An answer to a model is far smaller; the entries for the search are the rest. */
  answerBytes: 4 * MB,
  lookMs: 250,
  /** Between two looks at the parser itself. For so long its memory can stand above the limit. */
  peekMs: 50,
} as const;

/** What one operation gives a model, and what a map takes of it (L45, rule 4). */
export const ANSWER_TOKENS = 4_000;
export const MAP_TOKENS = 1_500;

/** The entries that one file gives to the search, their text in bytes, and the longest one in characters (rule 13). */
export const ENTRY_CAPS = { entries: 500, text: 200_000, each: 2_000 } as const;

/** The kinds of files that are read. `ofx`: an export of a bank or a broker, also a `.qfx`. `gsheet`: a sheet that exists at Google alone, as its service tells it. */
export const KINDS = [
  ...(['xlsx', 'xlsm', 'csv', 'tsv', 'ofx', 'gsheet', 'docx', 'pptx', 'pdf', 'html', 'text'] as const),
] as const;

export const FAULT_CODES = [
  ...(['invalid_file', 'too_large', 'unsupported', 'invalid_argument', 'not_found', 'conflict'] as const),
  ...(['timeout', 'needs_app', 'tool_failed'] as const),
] as const;
export type FaultCode = (typeof FAULT_CODES)[number];

/**
 * Ends the reading of a file. Its words may hold names out of the file, so they go to the model with the labels of the
 * file and are never logged.
 */
export class DocFault extends Error {
  readonly code: FaultCode;
  constructor(code: FaultCode, message: string) {
    super(message);
    this.name = 'DocFault';
    this.code = code;
  }
}
/** The owner alone can open it, so whoever hears this says so and does not say that it cannot be done yet. */
export const LOCKED = 'the file is protected with a password. Ask for a copy saved without one';
export const locked = (): DocFault => new DocFault('unsupported', LOCKED);
export const broken = (what: string): DocFault =>
  new DocFault('invalid_file', `the file is damaged or unsafe: ${what}`);
export const tooLarge = (what: string): DocFault => new DocFault('too_large', what);
export const wrong = (what: string): DocFault => new DocFault('invalid_argument', what);
/** A changed file, or a new one, that is not what it has to be. It is thrown away. */
export const failed = (what: string): DocFault =>
  new DocFault('tool_failed', `the changed file did not pass its check, so nothing was changed: ${what}`);
export const notMade = (what: string): DocFault =>
  new DocFault('tool_failed', `the new file did not pass its check, so it was not written: ${what}`);
/** What only the app itself, or the owner in it, can do without a loss (L45, rule 15). */
export const needsApp = (what: string): DocFault => new DocFault('needs_app', what);
