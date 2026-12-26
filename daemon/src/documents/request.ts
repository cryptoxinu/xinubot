import type { Ask, Parsed } from './parse.ts';
import type { Stated, Work } from './work.ts';

/** What lies in the folder of a parser, beside the program: what is asked, and the files. */
export const REQUEST = 'request.json';
/** The file, a second one of a question or a change, more that pages are taken from, and a new one that is to be checked. */
export const INPUTS = {
  ...({ input: 'input', other: 'other', next: 'next' } as const),
  ...({ third: 'third', fourth: 'fourth', fifth: 'fifth', sixth: 'sixth' } as const),
  ...({ seventh: 'seventh', eighth: 'eighth', ninth: 'ninth', tenth: 'tenth' } as const),
} as const;
export type InputName = keyof typeof INPUTS;
/** The files that pages are taken from, in the order of their numbers. */
export const SOURCES = [
  ...(['input', 'other', 'third', 'fourth', 'fifth'] as const),
  ...(['sixth', 'seventh', 'eighth', 'ninth', 'tenth'] as const),
] satisfies InputName[];
/** What a writer leaves in its scratch folder. */
export const MADE = 'tmp/made';
export const STATED = 'tmp/stated.json';

/** One file of a job, by the digest that the daemon worked out. */
export interface Given {
  name: string;
  tag: string;
  /** Its flag that asks for a full calculation is ours, so what the app stored in it holds still (L45, rule 9). */
  hasOwnFlag?: true;
  /** It is no file but what the service says of a sheet. Only code of ours states that, never a name or the bytes. */
  form?: 'gsheet';
}
/** `today`: the day by the clock of the daemon. */
export type Request = { files: Partial<Record<InputName, Given>>; today: string } & Asked;
export type Asked =
  | { ask: Ask; withEntries: boolean }
  /** `stated`: what the writer said of its work, for the one who checks it. */
  | { work: Work; stated?: Stated };
export type Said =
  | { ok: Parsed }
  | { fault: { code: string; message: string } }
  /** The kind of an error that no rule foresaw, and nothing of its words, which can hold text of the file. */
  | { failed: string };
