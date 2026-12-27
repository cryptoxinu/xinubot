import { posix } from 'node:path';
import { NotPlain } from '../../plain-yaml.ts';
import { skillFront } from '../../bots/skill-front.ts';
import { XinuError } from '../../errors.ts';
import { SKILL_FILE, isSkillName, requireSize } from '../../skills/folder.ts';
import { listed } from '../../skills/listed.ts';
import type { ListedSkill, SkillFiles } from '../../skills/types.ts';
import { bytesIn, textIn } from './files.ts';
import type { Layout } from './manifest.ts';
import type { Skipped } from './types.ts';

/** A skill as it stands in a copy, and what it is made of. */
export interface FoundSkill {
  skill: ListedSkill;
  files: SkillFiles;
  /** Its folder in the plug-in. Empty: the plug-in itself. */
  at: string;
  /** Of the plug-in: those that the skill is read from. */
  paths: string[];
  /** As its author wrote it, for the report. */
  description: string;
  isCommand: boolean;
  /** Its first lines name commands to run on an event. */
  hasHooks: boolean;
}
export const MAX_SKILLS = 200;
const MAX_DESCRIPTION = 1000;

/** The skills of one copy: its folders with a `SKILL.md`, and its commands as skills that only the owner starts. */
export async function skillsIn(
  root: string,
  id: string,
  paths: readonly string[],
  layout: Pick<Layout, 'skills' | 'commands' | 'hooks'>,
): Promise<{ found: FoundSkill[]; skipped: Skipped[] }> {
  if (layout.skills.length + layout.commands.length > MAX_SKILLS)
    throw new XinuError('invalid_argument', `it brings more than ${MAX_SKILLS} skills`);
  const hooks = new Set(layout.hooks);
  const found = new Map<string, FoundSkill>();
  const skipped: Skipped[] = [];
  const take = async (path: string, read: () => Promise<FoundSkill>): Promise<void> => {
    try {
      const one = await read();
      const { name } = one.skill;
      if (found.has(name)) skipped.push({ path, reason: 'another skill in it has the same name' });
      else found.set(name, one);
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      skipped.push({ path, reason: e.message });
    }
  };
  for (const at of layout.skills)
    await take(at === '' ? SKILL_FILE : at, async () => {
      // A hook is no part of a skill, wherever it lies: nobody opens it once it is copied (rule 40).
      const own = paths.filter((p) => (at === '' || p.startsWith(`${at}/`)) && !hooks.has(p));
      requireSize(own.length, 0);
      const files = new Map<string, Uint8Array>();
      let bytes = 0;
      for (const path of own) {
        const data = await bytesIn(root, path, 10_000_000);
        requireSize(own.length, (bytes += data.byteLength));
        files.set(at === '' ? path : path.slice(at.length + 1), data);
      }
      return asFound(id, files, own, at);
    });
  for (const path of layout.commands)
    await take(path, async () => {
      const { files, hasHooks } = commandSkill(path, await textIn(root, path));
      return { ...asFound(id, files, [path], ''), isCommand: true, hasHooks };
    });
  return { found: [...found.values()], skipped };
}

function asFound(id: string, files: SkillFiles, paths: string[], at: string): FoundSkill {
  const skill = listed(files, {
    ...{ origin: 'plugin' as const, source: id, key: `skill:${id}`, trusted: false },
    ...(at === '' ? {} : { folder: posix.basename(at) }),
  });
  const front: Record<string, unknown> =
    skillFront(new TextDecoder().decode(files.get(SKILL_FILE)))?.front ?? {};
  const said = front['description'];
  return {
    ...{ skill, files, at, paths, isCommand: false, hasHooks: front['hooks'] !== undefined },
    description: typeof said === 'string' ? said : '',
  };
}

/**
 * A command as a skill of one file. What the owner signs is the digest of this text, so its form stays as it is: another
 * one would switch each command off that somebody has on.
 */
export function commandSkill(path: string, text: string): { files: SkillFiles; hasHooks: boolean } {
  const name = path
    .replace(/^(?:.*\/)?commands\//, '')
    .replace(/\.md$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!isSkillName(name)) throw new XinuError('invalid_argument', 'its name gives no name for a skill');
  const { front, body } = frontIn(text);
  const said = front['description'];
  const words = typeof said === 'string' ? said.toWellFormed().replace(/\s+/g, ' ').trim() : '';
  const description = [...(words === '' ? `The command ${name}` : words)].slice(0, MAX_DESCRIPTION).join('');
  const whole = [
    ...['---', `name: ${name}`, `description: ${JSON.stringify(description)}`],
    ...['disable-model-invocation: true', '---', body.trim(), ''],
  ].join('\n');
  return { files: new Map([[SKILL_FILE, Buffer.from(whole)]]), hasHooks: front['hooks'] !== undefined };
}
function frontIn(text: string): { front: Record<string, unknown>; body: string } {
  try {
    return skillFront(text) ?? { front: {}, body: text };
  } catch (e) {
    if (e instanceof NotPlain)
      throw new XinuError('invalid_argument', `its first lines cannot be read: ${e.message}`);
    throw e;
  }
}
