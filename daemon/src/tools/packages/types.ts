import type { ErrorCode } from '@xinu/proto';
import { XinuError } from '../../errors.ts';

export type Family = 'npm' | 'pip';

/** What a command asks for, before anybody has looked which version that is. `spec`: in the words of its manager. */
export interface Wanted {
  manager: Family;
  name: string;
  spec: string;
}

/** One package as the owner approves it, by its bytes (CHANGES 423). It stands in the action and is never worked out again. */
export interface ApprovedPackage {
  manager: Family;
  name: string;
  version: string;
  /** The host of its list, fixed in our code. */
  source: string;
  /** `sha512-` or `sha256-` and the digest in base64. */
  integrity: string;
  /** The day it came out, as its source says. */
  published: string;
  /** Of npm: the folders that it goes into. */
  at?: string[];
  /** The package that it comes along with, as `<name> <version>`. Missing: the command or a list asks for it itself. */
  along?: string;
  /** Of npm: the other name under which it was asked for, and under which programs find it. */
  calledAs?: string;
}

export interface Coming {
  packages: ApprovedPackage[];
  /** Those that came out less than seven days ago: a stolen name is mostly found out in that time (R-163, point 3). */
  young: string[];
}

/** Reads a list of a source. Null: the source knows nothing of that name. */
export type ReadList = (url: URL, accept: string) => Promise<unknown>;

/** What the choice of the versions needs besides the lists. */
export interface Choosing {
  read: ReadList;
  now: number;
  /** Whether this bot has these bytes from an earlier yes. They are taken again, so that the owner is not asked twice. */
  has: (p: Pick<ApprovedPackage, 'manager' | 'name' | 'integrity'>) => boolean;
}

export const PROVED_MS = 7 * 24 * 60 * 60_000;
/** More than this nobody reads on a card. */
export const MOST_PACKAGES = 200;

/** An `unsupported` names the row of the shell that says what can be had instead. */
export const cannot = (why: string, code: ErrorCode = 'unsupported'): XinuError =>
  new XinuError(
    code,
    `${why}. Nothing was installed`,
    code === 'unsupported' ? { notYet: 'packages' } : undefined,
  );

/** A field of a list, which strangers wrote. */
export const fieldOf = (of: unknown, name: string): unknown =>
  typeof of === 'object' && of !== null && Object.hasOwn(of, name)
    ? (of as Record<string, unknown>)[name]
    : undefined;
export const textOf = (of: unknown, name: string): string => {
  const value = fieldOf(of, name);
  return typeof value === 'string' ? value : '';
};
export const textsOf = (of: unknown): string[] =>
  Array.isArray(of) ? of.filter((x) => typeof x === 'string') : [];
/** The pairs of an object whose values are texts. */
export const pairsOf = (of: unknown): [string, string][] =>
  typeof of === 'object' && of !== null
    ? Object.entries(of).filter((e): e is [string, string] => typeof e[1] === 'string')
    : [];

/** Registry timestamps are UTC. Date.parse alone can roll a missing day into the next month. */
export const timeOf = (text: string, now: number): number | null => {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$/.test(text)) return null;
  const at = Date.parse(text);
  return at <= now && new Date(at).toISOString().slice(0, 19) === text.slice(0, 19) ? at : null;
};
export const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);
