import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize, relative } from 'node:path';
import { XinuError } from '../../errors.ts';
import type { Layer } from './folders.ts';
import { pathError } from './open.ts';
import { folded, isOurs, isSensitive } from './sensitive.ts';

/**
 * First match wins, in this order: `sensitive`, which is the bot's own and closed to every order, `guarded`, which opens
 * for one act with the sheet of the owner (R-711), `workspace`, the folders, `outside` (rule 2).
 */
export type PathZone = 'workspace' | 'folder_read' | 'folder_write' | 'outside' | 'guarded' | 'sensitive';
export interface Resolved {
  /** Every link followed. The last parts may not exist yet. */
  real: string;
  zone: PathZone;
  folderId?: string;
  hostChoice?: string;
  relPath?: string;
  /** In the workspace: the path from its root, as `files/notes.txt`. */
  inWorkspace?: string;
  /** Guarded by a name on the way to it, as a link `.zshrc` into a folder of settings: that name. */
  named?: string;
  /**
   * Of a guarded place that no path leads to, or that is closed to the run for another reason as well: why. It says
   * something of what stands there, so not everybody is told, and no order and no signature opens it.
   */
  unreached?: XinuError;
}
export interface PathGuard {
  /** Only for reads through Host, which checks the selected root and every component itself. */
  chosen?(path: string, runId: string): Resolved | undefined;
  chosenInSpace?(path: string, space: string): Resolved | undefined;
  /** Relative paths begin at the run's `files/`. */
  resolve(input: string, runId: string, journalMate?: string): Resolved;
  /** The path as it was given, and what each link on the way makes of it. */
  names(input: string, runId: string): string[];
  /** Whether the last part of a path as it was given is a link itself. `resolve` has followed it. */
  isLink(input: string, runId: string): boolean;
  /** The zone of a path that is real already, as one that a listing of a real folder gave. */
  zoneOf(real: string, runId: string, journalMate?: string): Resolved;
  /** Whether something closed to the run lies inside a real folder, so that no tool may take it as a whole. */
  holdsClosed(real: string, runId: string): boolean;
}

const MAX_PATH = 4096;
/** The other name that macOS gives to everything on its data volume. */
const DATA_VOLUME = '/System/Volumes/Data';

/** Whether `path` is `root` or lies in it. Both are real paths, so letters must match: a disk may tell `A` from `a`. */
export const isIn = (path: string, root: string): boolean =>
  path === root || path.startsWith(root.endsWith('/') ? root : `${root}/`);

export class FileGuard implements PathGuard {
  readonly #root: string;
  readonly #spaceOf: (runId: string) => string;
  readonly #layers: (space: string) => Layer[];

  constructor(o: {
    dataRoot: string;
    spaceOf: (runId: string) => string;
    layers: (space: string) => Layer[];
  }) {
    this.#root = o.dataRoot;
    this.#spaceOf = o.spaceOf;
    this.#layers = o.layers;
  }

  chosen(input: string, runId: string): Resolved | undefined {
    if (!isAbsolute(input)) return;
    return this.chosenInSpace(input, this.#spaceOf(runId));
  }
  chosenInSpace(input: string, space: string): Resolved | undefined {
    return chosenIn(input, this.#layers(space), this.#root);
  }
  resolve(input: string, runId: string, journalMate?: string): Resolved {
    const raw = this.#whole(input, runId);
    requirePath(raw, input);
    const closed = this.#closedOnTheWay(withoutEnd(raw), runId);
    let real: string;
    try {
      real = realPath(raw, input);
    } catch (e) {
      // The error would say what stands in a place that is closed.
      const at = closed.find((c) => c.zone === 'sensitive') ?? closed.at(-1);
      if (at === undefined) throw e;
      const why = e instanceof XinuError ? e : new XinuError('tool_failed', `${input} cannot be looked at`);
      return at.zone === 'guarded' ? { ...at, unreached: why } : at;
    }
    const zone = this.#closedAt(real, runId);
    if (zone === 'sensitive') return { real, zone };
    const open = (): Resolved => {
      this.#requireItself(raw, real, input, runId);
      return this.#around(real, runId, journalMate);
    };
    const named = zone === 'guarded' ? undefined : closed.find((c) => c.zone === 'guarded')?.real;
    if (zone === undefined && named === undefined) return open();
    // A guarded name opens nothing that is closed without it: the folder of another space, or one that Host alone reads.
    const at = { real, zone: 'guarded' as const, ...(named === undefined ? {} : { named }) };
    try {
      if (open().hostChoice !== undefined) throw new XinuError('permission_missing', 'This path is private.');
      return at;
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      return { ...at, unreached: e };
    }
  }

  /** In a folder chosen through Host only the file itself will do, and no link to it. */
  #requireItself(raw: string, real: string, input: string, runId: string): void {
    if (
      ((real !== withoutEnd(raw) &&
        !(dirname(real) === dirname(raw) && folded(real) === folded(raw) && !this.isLink(input, runId))) ||
        raw.split('/').includes('..')) &&
      this.#layers(this.#spaceOf(runId)).some(
        (l) => l.folder?.hostChoice && (isIn(raw, l.path) || isIn(real, l.path)),
      )
    )
      throw new XinuError('permission_missing', 'Use the file itself in the chosen folder.');
  }

  names(input: string, runId: string): string[] {
    return waysOf(withoutEnd(this.#whole(input, runId)));
  }

  isLink(input: string, runId: string): boolean {
    const path = withoutEnd(this.#whole(input, runId));
    return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;
  }

  #whole(input: string, runId: string): string {
    if (isAbsolute(input)) return input;
    return join(realpathSync.native(this.#root), 'workspaces', runId, 'files', input);
  }

  /** The path from the root of the workspace of the run, for what lies in it. */
  #inWorkspace(real: string, runId: string): string | undefined {
    const own = join(realpathSync.native(this.#root), 'workspaces', runId);
    return isIn(real, join(own, 'files')) || isIn(real, join(own, 'tmp')) ? relative(own, real) : undefined;
  }
  /** Whether its name alone closes a path: to every order, or until the owner signs for it. */
  #closedAt(path: string, runId: string): 'sensitive' | 'guarded' | undefined {
    const inWorkspace = this.#inWorkspace(path, runId);
    if (inWorkspace !== undefined) return isSensitive(`/${inWorkspace}`) ? 'guarded' : undefined;
    if (isOurs(path) || isIn(folded(path), folded(realpathSync.native(this.#root)))) return 'sensitive';
    return isSensitive(path) ? 'guarded' : undefined;
  }
  /** The closed ones among the paths by which one leads on, the one where it ends last. */
  #closedOnTheWay(path: string, runId: string): (Resolved & { zone: 'sensitive' | 'guarded' })[] {
    return waysOf(path).flatMap((real) => {
      const zone = this.#closedAt(real, runId);
      return zone === undefined ? [] : [{ real, zone }];
    });
  }

  zoneOf(real: string, runId: string, journalMate?: string): Resolved {
    const closed = this.#closedAt(real, runId);
    return closed === undefined ? this.#around(real, runId, journalMate) : { real, zone: closed };
  }
  /** By the folder around it, whatever its name is. */
  #around(real: string, runId: string, journalMate?: string): Resolved {
    const inWorkspace = this.#inWorkspace(real, runId);
    if (inWorkspace !== undefined) return { real, zone: 'workspace', inWorkspace };

    const found = this.#layers(this.#spaceOf(runId)).findLast((l) => isIn(real, l.path));
    if (found === undefined) return { real, zone: 'outside' };
    const { folder, label } = found;
    if (folder === null)
      throw new XinuError(
        'policy_blocked',
        `the folder ${label} belongs to another space, or the owner has to open it again`,
      );
    if (folder.hostChoice) {
      const s = lstatSync(real, { throwIfNoEntry: false });
      if (
        s &&
        (s.isSymbolicLink() ||
          (s.isFile() &&
            s.nlink !== 1 &&
            !(s.nlink === 2 && journalMate && real !== journalMate && isPair(real, journalMate))))
      )
        throw new XinuError('permission_missing', 'Use a file with one name in the chosen folder.');
    }
    return {
      ...(folder.hostChoice && { hostChoice: folder.hostChoice, relPath: relative(folder.path, real) }),
      real,
      zone: folder.access === 'write' ? 'folder_write' : 'folder_read',
      folderId: folder.id,
    };
  }

  holdsClosed(real: string, runId: string): boolean {
    const closed = this.#layers(this.#spaceOf(runId)).filter((l) => l.folder === null);
    return [realpathSync.native(this.#root), ...closed.map((l) => l.path)].some((path) => isIn(path, real));
  }
}

const withoutEnd = (path: string): string => normalize(path).replace(/(.)\/+$/, '$1');

const MOST_LINKS = 40;
/**
 * The path as it was named, the path that each link on the way makes of it, and where it ends, as far as the disk says it.
 * Unlike `realPath` it needs nothing to be there: a link whose end is missing leads somewhere as well.
 */
function waysOf(path: string): string[] {
  const all = [path];
  let at = '/';
  let left = path.split('/');
  let links = 0;
  for (let name = left.shift(); name !== undefined; name = left.shift()) {
    // `join` takes out what is empty or `.`, and goes up for `..`.
    const next = join(at, name);
    const leads = next === at || name === '..' ? null : linkAt(next);
    if (leads === null) {
      at = next;
      continue;
    }
    if (++links > MOST_LINKS) return all;
    if (isAbsolute(leads)) at = '/';
    left = [...leads.split('/'), ...left];
    all.push(join(at, ...left));
  }
  return [...all, at];
}
/** Where a link leads, and null for whatever is none. */
function linkAt(path: string): string | null {
  try {
    return readlinkSync(path);
  } catch {
    return null;
  }
}

function requirePath(path: string, input: string): void {
  if (input === '' || input.includes('\0') || path.length > MAX_PATH)
    throw new XinuError('invalid_argument', 'this is not a path');
  if (/^~|^\$/.test(input))
    throw new XinuError(
      'invalid_argument',
      '~ and variables are not expanded in a path; write the whole path, or one relative to the workspace',
    );
}

/** The real path of something that may not exist yet: links are followed as far as there is anything. */
function realPath(path: string, input: string): string {
  const whole = withoutEnd(path);
  const missing: string[] = [];
  for (let at = whole; ; at = dirname(at)) {
    try {
      return join(oneName(realpathSync.native(at)), ...missing);
    } catch (e) {
      if ((e as { code?: string }).code !== 'ENOENT') throw pathError(e, input);
      // Something is there after all: a link whose end is missing. To write through it would make a file elsewhere.
      if (lstatSync(at, { throwIfNoEntry: false }) !== undefined)
        throw new XinuError('invalid_argument', `${input} is a link that leads nowhere`);
      missing.unshift(at.slice(dirname(at).length).replace(/^\//, ''));
    }
  }
}

/** A path under the second name of the data volume is given its first one, by which everything else knows it. */
function oneName(real: string): string {
  if (!folded(real).startsWith(folded(`${DATA_VOLUME}/`))) return real;
  try {
    const short = realpathSync.native(real.slice(DATA_VOLUME.length));
    const [a, b] = [lstatSync(real), lstatSync(short)];
    return a.ino === b.ino && a.dev === b.dev ? short : real;
  } catch {
    return real;
  }
}

/** Only crash recovery supplies the other journalled name. Both leaves must still be this one file. */
function isPair(path: string, other: string): boolean {
  const a = lstatSync(path, { bigint: true });
  const b = lstatSync(other, { bigint: true, throwIfNoEntry: false });
  return b?.isFile() === true && a.ino === b.ino && a.dev === b.dev && realpathSync.native(other) === other;
}

function chosenIn(input: string, layers: readonly Layer[], root: string): Resolved | undefined {
  if (
    !isAbsolute(input) ||
    input.includes('\0') ||
    input.length > MAX_PATH ||
    input.split('/').includes('..')
  )
    return;
  const real = withoutEnd(input);
  const folder = layers.findLast((l) => isIn(real, l.path))?.folder;
  if (!folder?.hostChoice) return;
  if (isSensitive(real) || isIn(folded(real), folded(realpathSync.native(root))))
    throw new XinuError('permission_missing', 'This path is private.');
  return {
    real,
    folderId: folder.id,
    zone: folder.access === 'write' ? 'folder_write' : 'folder_read',
    hostChoice: folder.hostChoice,
    relPath: relative(folder.path, real),
  };
}

export function forRead(
  guard: Pick<PathGuard, 'resolve' | 'chosen'>,
  input: string,
  runId: string,
): Resolved {
  return guard.chosen?.(input, runId) ?? guard.resolve(input, runId);
}
