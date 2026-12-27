import { constants, existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { type SkillSpaces, spacesOfSkillText } from '../bots/skill-front.ts';
import { XinuError } from '../errors.ts';
import { isPlugIn } from '../mcp/pinned-copy.ts';
import { openReal } from '../tools/paths/open.ts';
import { SKILL_FILE, requireSize } from './folder.ts';
import { listed } from './listed.ts';
import type { BrokenSkill, ListedSkill, SkillFiles, SkillOrigin, SkillSource } from './types.ts';

/** A folder on the disk that holds one skill, and what it is called. */
export interface SkillPlace {
  path: string;
  /** `builtin` or the id of an extension. */
  source: string;
  /** Its name, where the folder has it. */
  folder?: string;
}
type Known = {
  as: string;
  skill: ListedSkill | null;
  problem: string;
  place: SkillPlace;
  spaces?: SkillSpaces;
};

/**
 * Skills in folders of the app or of an extension. Nothing in them is run, no link in them is followed, and what is
 * found there is only a claim until its digest is the pinned one.
 */
export class DiskSkills implements SkillSource {
  readonly origin: SkillOrigin;
  readonly #places: () => SkillPlace[];
  readonly #known = new Map<string, Known>();

  constructor(origin: SkillOrigin, places: () => SkillPlace[]) {
    this.origin = origin;
    this.#places = places;
  }

  async list(): Promise<ListedSkill[]> {
    return (await this.#look()).flatMap((k) => k.skill ?? []);
  }
  async broken(): Promise<BrokenSkill[]> {
    return (await this.#look()).flatMap(({ skill, place, problem, spaces }) => {
      const qualifiedName = `${place.source}:${place.folder ?? 'unknown'}`;
      return skill === null ? [{ qualifiedName, problem, ...(spaces === undefined ? {} : { spaces }) }] : [];
    });
  }

  /** The bytes of one skill, each read once. */
  read(ref: ListedSkill): Promise<SkillFiles> {
    const at = [...this.#known.values()].find((k) => k.skill === ref || same(k.skill, ref));
    if (at === undefined) throw new XinuError('not_found', 'this skill is no longer there');
    return this.#bytes(at.place.path);
  }
  /** Reads the folder anew at the next look, although it seems the same. */
  forget(ref: ListedSkill): void {
    for (const [path, k] of this.#known) if (same(k.skill, ref)) this.#known.delete(path);
  }

  async #look(): Promise<Known[]> {
    const places = this.#places();
    const paths = new Set(places.map((p) => p.path));
    for (const path of this.#known.keys()) if (!paths.has(path)) this.#known.delete(path);
    const all: Known[] = [];
    for (const place of places) all.push(await this.#at(place));
    return all;
  }
  async #at(place: SkillPlace): Promise<Known> {
    let as = '';
    let spaces: SkillSpaces | undefined;
    try {
      as = filesIn(place.path)
        .map((f) => f.state)
        .join('\n');
      const there = this.#known.get(place.path);
      if (there?.as === as) return there;
      const files = await this.#bytes(place.path);
      const text = files.get(SKILL_FILE);
      const of = text === undefined ? 'unsure' : spacesOfSkillText(Buffer.from(text).toString('utf8'));
      // The name of a broken import is told to nobody, so one that names no space is told of everywhere.
      if (of !== 'unsure') spaces = of;
      const skill = listed(files, {
        ...{ origin: this.origin, source: place.source, key: `skill:${place.source}` },
        ...{ trusted: this.origin === 'builtin' },
        ...(place.folder === undefined ? {} : { folder: place.folder }),
      });
      return this.#keep({ as, skill, problem: '', place });
    } catch (e) {
      const problem = e instanceof XinuError ? e.message : 'it cannot be read';
      return this.#keep({ as, skill: null, problem, place, ...(spaces === undefined ? {} : { spaces }) });
    }
  }
  #keep(k: Known): Known {
    this.#known.set(k.place.path, k);
    return k;
  }

  async #bytes(root: string): Promise<SkillFiles> {
    const real = realpathSync.native(root);
    const found = filesIn(real);
    const files = new Map<string, Uint8Array>();
    let bytes = 0;
    for (const { path, size } of found) {
      const file = await openReal(join(real, path), constants.O_RDONLY);
      try {
        // No more than was there when it was looked at, whatever is appended meanwhile.
        const data = Buffer.alloc(size + 1);
        let at = 0;
        for (let n = 1; n > 0 && at < data.length; at += n)
          ({ bytesRead: n } = await file.read(data, at, data.length - at, at));
        requireSize(0, (bytes += at));
        if (at > size) throw new XinuError('conflict', 'this skill is being changed');
        files.set(path, data.subarray(0, at));
      } finally {
        await file.close();
      }
    }
    return files;
  }
}

const same = (a: ListedSkill | null, b: ListedSkill): boolean =>
  a !== null && a.qualifiedName === b.qualifiedName && a.digest === b.digest;

/** Folders without files count too. */
const MAX_ENTRIES = 1_000;
/** The plain files of a folder. A link, a pipe or anything else that is no file makes it no skill. */
function filesIn(root: string): { path: string; size: number; state: string }[] {
  const found: { path: string; size: number; state: string }[] = [];
  let [bytes, seen] = [0, 0];
  const walk = (below: string): void => {
    for (const e of readdirSync(join(root, below), { withFileTypes: true })) {
      if (e.name === '.DS_Store') continue;
      if (++seen > MAX_ENTRIES) throw new XinuError('invalid_argument', 'it holds too many folders');
      const path = below === '' ? e.name : `${below}/${e.name}`;
      if (e.isDirectory()) {
        walk(path);
        continue;
      }
      if (!e.isFile()) throw new XinuError('invalid_argument', 'it holds a link, and none is followed');
      const s = lstatSync(join(root, path), { bigint: true });
      found.push({
        ...{ path, size: Number(s.size) },
        state: [path, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(' '),
      });
      requireSize(found.length, (bytes += Number(s.size)));
    }
  };
  walk('');
  return found.sort((a, b) => (a.path < b.path ? -1 : 1));
}

const BUILT_IN = [
  join(import.meta.dirname, 'recipes', 'skills'),
  join(import.meta.dirname, '..', '..', '..', 'recipes', 'skills'),
].find((dir) => existsSync(dir));

/** The skills that ship with the daemon: beside the bundle, or in the source at the top of the repository. */
export const builtinSkills = (root = BUILT_IN): DiskSkills =>
  new DiskSkills('builtin', () =>
    foldersIn(root).map((folder) => ({ path: join(root ?? '', folder), source: 'builtin', folder })),
  );

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** Not what the sources of our own are called, so that no copy can pass for one of them. */
export const TAKEN: readonly string[] = ['bot', 'shared', 'builtin'];
/**
 * Skill folders that an import has copied to `<root>/<id>/<digest>/` (L28b). More than one digest of an id can be there
 * during an update; the pinned one counts. A plug-in is none of them: `sources/installed.ts` lists what it brings.
 */
export const externalSkills = (root: string): DiskSkills =>
  new DiskSkills('external', () =>
    foldersIn(root)
      .filter((id) => ID.test(id) && !TAKEN.includes(id) && !isPlugIn(root, id))
      .flatMap((id) =>
        foldersIn(join(root, id))
          .filter((digest) => existsSync(join(root, id, digest, 'SKILL.md')))
          .map((digest) => ({ path: join(root, id, digest), source: id })),
      ),
  );

function foldersIn(root: string | undefined): string[] {
  if (root === undefined || !existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}
