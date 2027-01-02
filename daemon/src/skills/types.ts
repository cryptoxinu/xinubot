import type { Labels } from '@xinu/proto';
import type { SkillSpaces } from '../bots/skill-front.ts';
import type { Hidden } from './hidden.ts';

export type SkillOrigin = 'bot' | 'shared' | 'external' | 'plugin' | 'builtin';

export interface SkillRef {
  name: string;
  /** `bot:`, `shared:`, the id of an extension with a colon, or `builtin:`, and then the name. */
  qualifiedName: string;
  origin: SkillOrigin;
  /** Its line in the index. For a skill with words of others it holds none of them. */
  line: string;
  digest: string;
  /** Of ours, or written by the owner. Everything else is data. */
  trusted: boolean;
  labels: Labels;
  /** Its files that could be run. */
  scripts: string[];
  declaredTools: string[];
  /** Empty: every space. */
  spaces: string[];
}

/** By what a skill is found. Of one with words of others: its name and its line alone. */
export interface About {
  title: string;
  description: string;
  /** Sentences for when it is meant, and for when it was not. */
  when: string[];
  notFor: string[];
  body: string;
  /**
   * No bot can change its text: it comes with the program, or the owner taught it. Then the words of its steps count too.
   * Of any other skill they only part two that are as good, so that one tap on an edit never gives it more use.
   */
  isFixed?: true;
}

/** What a source knows of a skill beyond the contract. */
export interface ListedSkill extends SkillRef {
  /** The key of its setting among the signed items. */
  key: string;
  about: About;
  /** How many it has. */
  files: number;
  /** In all its texts. */
  hidden: Hidden;
  /** Its file says that it is off until the owner enables it. */
  off?: boolean;
  /** Only the owner calls it, with `/<name>`. */
  onlyByName?: boolean;
}
/** A folder that is no skill, with what is wrong. */
export interface BrokenSkill {
  qualifiedName: string;
  problem: string;
  /** For which spaces it is, as far as its text says. */
  spaces?: SkillSpaces;
}

export type SkillFiles = ReadonlyMap<string, Uint8Array>;

export interface SkillSource {
  origin: SkillOrigin;
  list(bot: string): Promise<ListedSkill[]>;
  broken?(bot: string): Promise<BrokenSkill[]>;
  /** The bytes as they are now. Whoever reads them holds them against `ref.digest`. */
  read(ref: ListedSkill, bot: string): Promise<SkillFiles>;
}

export const NONE: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };
