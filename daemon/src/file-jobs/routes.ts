import { XinuError } from '../errors.ts';
import type { Unsupported } from '../tools/types.ts';
import { REDACT_CHECKS } from './checks/redact.ts';
import type { JobKind } from './types.ts';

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
  {
    ...{ kind: 'pdf.redact', route: 'library', on: true, ...EVERY, maxPages: 100, maxSeconds: 900 },
    checks: [...REDACT_CHECKS],
  },
  {
    ...{ kind: 'pdf.to_word', route: 'library', on: true, ...EVERY, maxSeconds: 180 },
    checks: ['it opens', 'every number in its order'],
  },
  {
    ...{ kind: 'pdf.to_workbook', route: 'library', on: true, ...EVERY, maxSeconds: 180 },
    checks: ['it opens', 'every number in its order'],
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

export const UNLOCK = 'unlock';
/** The same, for a job that the owner has answered: it needs no second word. */
export const ONCE_UNLOCKED = 'once_unlocked';
/** All that the tool says of what it cannot do (R-339), out of the tables above. */
export const NOT_YET: Readonly<Record<string, Unsupported>> = {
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
  [ONCE_UNLOCKED]: {
    kind: 'needs_you',
    what: 'The Mac that Xinu Bot runs on is locked. The work goes on by itself once it is unlocked, for up to 24 hours, and what comes of it is shown here. Nobody has to ask again.',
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
