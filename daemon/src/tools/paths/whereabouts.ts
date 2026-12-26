import { execFileSync } from 'node:child_process';
import { type BigIntStats, lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Clock } from '../../ports.ts';

/** How long a search through whole folders that found nothing counts. */
const NOT_THERE_MS = 60_000;
/** So many folders are looked at in such a search. */
const MAX_LOOKED = 50_000;

/** Where the folder is now; null when there is none. */
export function leadsTo(path: string): string | null {
  try {
    return statSync(path).isDirectory() ? realpathSync.native(path) : null;
  } catch {
    return null;
  }
}
/** The number that the disk gives to what lies at this path. It stays when the owner gives it another name. */
export const numberOf = (path: string): string | null => entryAt(path)?.ino.toString() ?? null;

function entryAt(path: string): BigIntStats | null {
  try {
    return lstatSync(path, { bigint: true });
  } catch {
    return null;
  }
}
/** Nothing changes its disk by getting another name, so it is on the one of the nearest folder that is still there. */
function diskNear(path: string): bigint | null {
  for (let at = path; ; at = dirname(at)) {
    const entry = entryAt(at);
    if (entry !== null || at === dirname(at)) return entry?.dev ?? null;
  }
}

/** Finds the folders of the owner that are not where they were, by their numbers. */
export class Whereabouts {
  readonly #clock: Clock;
  readonly #found = new Map<string, string>();
  /** When a search through folders last found nothing. */
  readonly #missed = new Map<string, number>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /** The real path of the folder of this number, which was at `path`. `among`: where to look when the disk cannot say. */
  find(number: string, path: string, among: () => readonly string[]): string | null {
    const isIt = (at: string): boolean => numberOf(at) === number && leadsTo(at) === at;
    const known = this.#found.get(number);
    if (known !== undefined && isIt(known)) return known;
    this.#found.delete(number);
    const disk = diskNear(path);
    if (disk === null) return null;
    const at = canSay(disk) ? askedOf(disk, number) : this.#lookedFor(number, disk, among);
    if (at === null || !isIt(at)) return null;
    this.#found.set(number, at);
    return at;
  }

  #lookedFor(number: string, disk: bigint, among: () => readonly string[]): string | null {
    const missed = this.#missed.get(number);
    if (missed !== undefined && this.#clock.elapsed() - missed < NOT_THERE_MS) return null;
    this.#missed.delete(number);
    const folders = [...among()];
    // The list grows while it is gone through, so what lies near the top is looked at first.
    for (const folder of folders) {
      const entry = entryAt(folder);
      if (entry?.dev !== disk) continue;
      if (entry.ino.toString() === number) return folder;
      if (folders.length < MAX_LOOKED) for (const inner of foldersIn(folder)) folders.push(inner);
    }
    this.#missed.set(number, this.#clock.elapsed());
    return null;
  }
}

function foldersIn(folder: string): string[] {
  try {
    return readdirSync(folder, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? [join(folder, e.name)] : [],
    );
  } catch {
    return [];
  }
}

/** The disks of a Mac open a folder by its number. The top of each has the number 2. */
const byNumber = (disk: bigint, number: string): string => `/.vol/${disk}/${number}`;
const canSay = (disk: bigint): boolean => entryAt(byNumber(disk, '2')) !== null;
function askedOf(disk: bigint, number: string): string | null {
  const cwd = byNumber(disk, number);
  if (entryAt(cwd)?.isDirectory() !== true) return null;
  try {
    // Only a program that is in it can say its path.
    const said = execFileSync('/bin/pwd', ['-P'], { cwd, env: {}, encoding: 'utf8', timeout: 2_000 });
    return said.replace(/\n$/, '');
  } catch {
    return null;
  }
}
