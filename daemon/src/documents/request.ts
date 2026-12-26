import type { Ask, Parsed } from './parse.ts';

/** What lies in the folder of a parser, beside the program: what is asked, and the file. */
export const REQUEST = 'request.json';
export const INPUT = 'input';

export interface Request {
  name: string;
  /** The digest of the file, worked out by the daemon. */
  tag: string;
  withEntries: boolean;
  /** The day by the clock of the daemon. */
  today: string;
  ask: Ask;
}
export type Said =
  | { ok: Parsed }
  | { fault: { code: string; message: string } }
  /** The kind of an error that no rule foresaw, and nothing of its words, which can hold text of the file. */
  | { failed: string };
