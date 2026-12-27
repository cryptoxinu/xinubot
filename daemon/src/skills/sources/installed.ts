import { lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { XinuError } from '../../errors.ts';
import type { ListedSkill, SkillFiles, SkillSource } from '../types.ts';

/** A plug-in that the owner has installed. */
export interface Installed {
  id: string;
  digest: string;
}
/** A skill of one, with the files of the copy that it was read from. */
export interface OpenSkill {
  skill: ListedSkill;
  files: SkillFiles;
  paths: readonly string[];
}
export interface InstalledParts {
  installed(): Installed[];
  /** The folder of its copy. */
  pathOf(p: Installed): string;
  /** Reads its skills out of files that are held against the signed digest. Null: it is off, or has just been put off. */
  open(id: string): Promise<OpenSkill[] | null>;
}

/**
 * The skills of plug-ins. Each is off until the owner has signed its digest, as every skill of somebody else is. A look at
 * the list asks the disk only whether a file was touched; whoever loads one has every byte of the plug-in checked.
 */
export class InstalledSkills implements SkillSource {
  readonly origin = 'plugin';
  readonly #p: InstalledParts;
  readonly #known = new Map<
    string,
    { digest: string; as: string; watched: string[]; skills: ListedSkill[] }
  >();

  constructor(p: InstalledParts) {
    this.#p = p;
  }

  async list(): Promise<ListedSkill[]> {
    const all = this.#p.installed();
    for (const id of this.#known.keys()) if (!all.some((p) => p.id === id)) this.#known.delete(id);
    const lists: ListedSkill[][] = [];
    for (const p of all) lists.push(await this.#of(p));
    return lists.flat();
  }
  async #of(p: Installed): Promise<ListedSkill[]> {
    const known = this.#known.get(p.id);
    if (known?.digest === p.digest && known.as === stateOf(known.watched)) return known.skills;
    this.#known.delete(p.id);
    const open = await this.#p.open(p.id);
    if (open === null) return [];
    const root = this.#p.pathOf(p);
    const files = open.flatMap((s) => s.paths).map((path) => join(root, path));
    const watched = [...new Set([root, ...files, ...files.map((f) => dirname(f))])];
    const skills = open.map((s) => s.skill);
    this.#known.set(p.id, { digest: p.digest, as: stateOf(watched), watched, skills });
    return skills;
  }

  async read(ref: ListedSkill): Promise<SkillFiles> {
    const open = await this.#p.open(ref.qualifiedName.split(':', 1)[0] ?? '');
    const hit = open?.find((s) => s.skill.name === ref.name);
    if (hit !== undefined) return hit.files;
    throw new XinuError(
      'conflict',
      `the skill ${ref.qualifiedName} was not loaded: its plug-in was removed, or its files were changed`,
    );
  }
}

/** Another one as soon as a file was written, put there or taken away. */
const stateOf = (paths: readonly string[]): string =>
  paths
    .map((path) => {
      const s = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      return s === undefined ? 'gone' : [s.ino, s.size, s.mtimeNs, s.ctimeNs].join(' ');
    })
    .join('\n');
