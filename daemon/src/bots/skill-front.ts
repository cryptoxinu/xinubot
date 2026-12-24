import { NotPlain } from '../plain-yaml.ts';
import { frontOf } from './front-matter.ts';
import { SPACES, isSpace } from './names.ts';

/** Longer front matter is no front matter, and nobody reads it. */
const MAX_FRONT = 16 * 1024;
type Front = Record<string, unknown>;

/** What stands above the text of a `SKILL.md`, and the text. Null when it does not begin so; throws `NotPlain`. */
export function skillFront(text: string): { front: Front; body: string } | null {
  const all = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const found = /^---[^\S\n]*\n([\s\S]*?)\n---[^\S\n]*(?:\n|$)/.exec(all.slice(0, MAX_FRONT));
  if (found === null) return null;
  return { front: frontIn(found[1] ?? ''), body: all.slice(found[0].length) };
}
function frontIn(yaml: string): Front {
  const read = (text: string): Front => frontOf(`---\n${text}\n---\n`);
  try {
    return read(yaml);
  } catch (e) {
    if (!(e instanceof NotPlain)) throw e;
    // Many skills written elsewhere have a colon in a sentence without quotes, which other readers let pass.
    const quoted = yaml.replace(/^([A-Za-z][\w-]*): +(?!["'|>[{&*!])(.*(?:: | #).*)$/gm, (_, key, value) => {
      return `${String(key)}: ${JSON.stringify(String(value).trim())}`;
    });
    try {
      return read(quoted);
    } catch {
      throw e;
    }
  }
}
const isObject = (v: unknown): v is Front => typeof v === 'object' && v !== null && !Array.isArray(v);
export const metadataOf = (front: Front): Front => (isObject(front['metadata']) ? front['metadata'] : {});

export const NO_SUCH_SPACE = `it names a space that there is not; the spaces are ${SPACES.join(' and ')}`;
/** The spaces that the first lines name, and whether they name anything else. None named: every space. */
export function spacesNamed(front: Front): { spaces: string[]; hasUnknown: boolean } {
  const value = metadataOf(front)['xinu-spaces'] ?? '';
  const words = (Array.isArray(value) ? value : [value]).flatMap((v: unknown) =>
    typeof v === 'string' ? v.split(/[\s,]+/).filter((w) => w !== '') : ['?'],
  );
  const names = [...new Set(words.map((w) => w.toLowerCase()))];
  return { spaces: names.filter(isSpace), hasUnknown: !names.every(isSpace) };
}

/** For which spaces a skill is. `unsure`: nobody can tell from its text, so it could be of any single one. */
export type SkillSpaces = readonly string[] | 'all' | 'unsure';
export function spacesOfSkillText(text: string | null): SkillSpaces {
  if (text === null) return 'unsure';
  try {
    const found = skillFront(text);
    if (found === null) return 'unsure';
    const { spaces, hasUnknown } = spacesNamed(found.front);
    if (spaces.length > 0) return spaces;
    return hasUnknown ? 'unsure' : 'all';
  } catch (e) {
    if (e instanceof NotPlain) return 'unsure';
    throw e;
  }
}
/**
 * The spaces whose chats may show a skill, of those that its bot `works` in; null for both is any chat. What could be of
 * either space is shown in neither, unless the bot has only one.
 */
export function shownIn(of: SkillSpaces, works: readonly string[] | null): readonly string[] | null {
  if (of === 'all') return works;
  if (of === 'unsure') return works?.length === 1 ? works : [];
  return works === null ? of : works.filter((s) => of.includes(s));
}

/** The file that says so for every file of the folder that this one is in. */
export const mainFileOf = (path: string): string =>
  `${/^(?:bots\/[^/]+\/)?skills\/[^/]+/.exec(path)?.[0] ?? ''}/SKILL.md`;
