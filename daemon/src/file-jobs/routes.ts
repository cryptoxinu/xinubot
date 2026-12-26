import { XinuError } from '../errors.ts';
import type { Unsupported } from '../tools/types.ts';
import { LATER } from './options.ts';
import type { JobKind, LaterKind } from './types.ts';

export type HostState = 'unlocked' | 'locked';
export type AppName = 'acrobat' | 'office';
interface Way {
  /** The versions of macOS on which the row did its fixture jobs ten times in ten (E10), by their first number. */
  versions: string[];
  states: HostState[];
  maxSeconds: number;
  /** Of all inputs together. */
  maxPages: number;
  /** Its checks by name. One that did not answer counts as one that could not run, and nothing is given out. */
  checks: string[];
}
export type RouteRow = { kind: JobKind; route: 'library'; on: boolean; why?: string } & Way;
/** A program of a vendor. There is no code that could run such a row, and none may be added without a change of the plan. */
export interface AppRow {
  app: AppName;
  route: 'app';
  on: false;
  why: string;
  nearest: string;
}

/**
 * Whether the fixture jobs passed on the host itself while its screen was locked (`spikes/E10/locked.sh`). Until then
 * a job asks for the Mac to be unlocked. This is the one line to turn after the run.
 */
const LOCKED_IS_PROVEN = false;
const STATES: HostState[] = LOCKED_IS_PROVEN ? ['unlocked', 'locked'] : ['unlocked'];
const EVERY = { versions: ['27'], states: STATES, maxPages: 500 };

/** The checks that the frame itself makes of every result. */
export const SAME_BYTES = 'the checked bytes';
export const ROUTES: readonly RouteRow[] = [
  {
    ...{ kind: 'pdf.pages', route: 'library', on: true, ...EVERY, maxSeconds: 600 },
    checks: ['only these pages', 'page count', 'words', 'pictures'],
  },
  {
    ...{ kind: 'pdf.ocr', route: 'library', on: true, ...EVERY, maxSeconds: 900 },
    checks: ['only words added', 'page count', 'words that were there', 'pictures', 'every page has words'],
  },
  {
    ...{ kind: 'pdf.to_images', route: 'library', on: true, ...EVERY, maxSeconds: 180 },
    checks: ['count', 'size'],
  },
  {
    ...{ kind: 'pdf.compare', route: 'library', on: true, ...EVERY, maxSeconds: 600 },
    checks: ['every page read', 'every page drawn'],
  },
];
export const APPS: readonly AppRow[] = [
  {
    ...{ app: 'acrobat', route: 'app', on: false },
    why: 'Adobe allows no program to work Acrobat for somebody without its own word for it, so Xinu Bot never starts or steers it',
    nearest: 'You can open the file in Acrobat yourself, and Xinu Bot goes on from what you save.',
  },
  {
    ...{ app: 'office', route: 'app', on: false },
    why: 'Microsoft does not support Word, Excel or PowerPoint being worked by a program on a Mac that nobody sits at, so Xinu Bot never starts or steers them',
    nearest: 'You can open the file there yourself, and Xinu Bot goes on from what you save.',
  },
];

const WHAT: Readonly<Record<LaterKind, { what: string; nearest: string }>> = {
  'pdf.redact': {
    what: 'Xinu Bot cannot black out parts of a PDF yet. Nothing was changed.',
    nearest: 'It can make a PDF without the pages that nobody may see.',
  },
  'pdf.to_word': {
    what: 'Xinu Bot cannot turn a PDF into a Word file yet.',
    nearest: 'It can read the PDF and write a new document.',
  },
  'pdf.to_workbook': {
    what: 'Xinu Bot cannot turn a PDF into a workbook yet.',
    nearest: 'It can read the tables of the PDF and make a new workbook.',
  },
};
export const UNLOCK = 'unlock';
/** All that the tool says of what it cannot do (R-339), out of the tables above. */
export const NOT_YET: Readonly<Record<string, Unsupported>> = {
  ...Object.fromEntries(LATER.map((k) => [k, { kind: 'not_built', ...WHAT[k], lane: 'L50b' } as const])),
  ...Object.fromEntries(
    APPS.map((a) => [a.app, { kind: 'not_allowed', what: `${a.why}.`, nearest: a.nearest } as const]),
  ),
  ...Object.fromEntries(
    ROUTES.flatMap(({ kind, on, why }) =>
      on || why === undefined ? [] : [[kind, { kind: 'not_allowed', what: why } as const]],
    ),
  ),
  [UNLOCK]: {
    kind: 'needs_you',
    what: 'Unlock the Mac that Xinu Bot runs on, and ask again. Work on files has not been tried with its screen locked yet, so it is not done then.',
    nearest: 'It can read the file and tell you what is in it.',
  },
};

export type Chosen = { row: RouteRow } | { notYet: string };
/** Which row does a job, by the table alone (rule 1). No word of a model has a part in it. */
export function choose(
  kind: JobKind,
  { version, state }: { version: string; state: HostState },
  rows: readonly RouteRow[] = ROUTES,
): Chosen {
  const all = rows.filter((r) => r.kind === kind);
  const on = all.filter((r) => r.on);
  if (on.length === 0 && all.length > 0) return { notYet: kind };
  const here = on.filter((r) => r.versions.includes(version.split('.')[0] ?? ''));
  if (here.length === 0)
    throw new XinuError(
      'route_unavailable',
      'this job has not been tried on the version of macOS that this Mac has, so it is not done here',
    );
  const row = here.find((r) => r.states.includes(state));
  return row === undefined ? { notYet: UNLOCK } : { row };
}
