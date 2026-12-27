import { XinuError } from '../../errors.ts';
import type { ListedSkill, SkillFiles, SkillSource } from '../types.ts';

/** A plug-in that the owner has installed. */
export interface Installed {
  id: string;
  digest: string;
}
/** A skill of one, with its files as they were read. */
export interface OpenSkill {
  skill: ListedSkill;
  files: SkillFiles;
}
export interface InstalledParts {
  installed(): Installed[];
  /** Another one as soon as any file of its copy was written, put there or taken away. Null: the copy is gone. */
  stateOf(p: Installed): string | null;
  /** Reads its skills out of files that are held against the signed digest. Null: it is off, or has just been put off. */
  open(id: string): Promise<OpenSkill[] | null>;
}

/**
 * The skills of plug-ins. Each is off until the owner has signed its digest, as every skill of somebody else is. A look at
 * the list asks the disk only whether any file of a plug-in was touched; whoever loads a skill has every byte checked.
 */
export class InstalledSkills implements SkillSource {
  readonly origin = 'plugin';
  readonly #p: InstalledParts;
  readonly #known = new Map<string, { digest: string; as: string; skills: ListedSkill[] }>();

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
    // Taken before the files are read, so that a change while they are is one that the next look sees.
    const as = this.#p.stateOf(p);
    const known = this.#known.get(p.id);
    if (known !== undefined && known.digest === p.digest && known.as === as) return known.skills;
    this.#known.delete(p.id);
    const open = await this.#p.open(p.id);
    if (open === null) return [];
    const skills = open.map((s) => s.skill);
    if (as !== null) this.#known.set(p.id, { digest: p.digest, as, skills });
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
