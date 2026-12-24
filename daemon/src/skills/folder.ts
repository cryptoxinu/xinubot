import { extname } from 'node:path';
import { isScript } from '../bots/needs-proposal.ts';
import { NO_SUCH_SPACE, metadataOf, skillFront, spacesNamed } from '../bots/skill-front.ts';
import { XinuError } from '../errors.ts';
import { NotPlain } from '../plain-yaml.ts';
import { sha256 } from '../tools/files/hash.ts';
import { type Hidden, seen } from './hidden.ts';
import type { SkillFiles } from './types.ts';

export const SKILL_FILE = 'SKILL.md';
export const MAX_FILES = 200;
export const MAX_BYTES = 10 * 1024 * 1024;
const MAX_DESCRIPTION = 1024;
/** What of a description is used (R-032). */
const USED = 200;

/** What `SKILL.md` says. */
export interface SkillText {
  name: string;
  /** The first 200 characters as plain text. */
  description: string;
  /** Without what nobody sees, which is counted in `hidden`. */
  body: string;
  hidden: Hidden;
  declaredTools: string[];
  spaces: string[];
  /** Sentences for when it is meant, and for when it is not, in `xinu-when` and `xinu-not-for`. */
  when: string[];
  notFor: string[];
  off: boolean;
  onlyByName: boolean;
}

const wrong = (why: string): never => {
  throw new XinuError('invalid_argument', why);
};
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const isSkillName = (name: string): boolean => name.length <= 64 && NAME.test(name);

/** Words without marks of any kind, in one line. */
export function plainLine(text: string, max: number): string {
  const plain = text
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<\/?[a-z][^>]{0,500}>/gi, '')
    .replace(/!?\[([^\]]{0,500})\]\([^)]{0,2000}\)/g, '$1')
    .replace(/[`*#]+/g, '')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ')
    .trim();
  const all = [...plain];
  if (all.length <= max) return plain;
  const cut = all.slice(0, max - 1).join('');
  return `${cut.replace(/\s+\S*$/, '') || cut}…`;
}

/**
 * Reads `SKILL.md`. `folder` is the name that it must have, where it is known. It throws `invalid_argument` with words
 * for the owner, and never repeats what the file says.
 */
export function readSkill(text: string, folder?: string): SkillText {
  const { front, body: raw } = frontIn(text);
  const { name, description } = front;
  if (typeof name !== 'string' || !isSkillName(name))
    return wrong('its name is not made of small letters, digits and single hyphens');
  if (folder !== undefined && name !== folder) return wrong('its name is not that of its folder');
  if (typeof description !== 'string' || description.trim() === '')
    return wrong('it has no description, so nobody knows when to use it');
  if ([...description].length > MAX_DESCRIPTION)
    return wrong(`its description has more than ${MAX_DESCRIPTION} characters`);
  const metadata = metadataOf(front);
  const { spaces, hasUnknown } = spacesNamed(front);
  if (hasUnknown) return wrong(NO_SUCH_SPACE);
  const words = (key: string): string[] => {
    const value = metadata[key];
    return typeof value === 'string' ? value.split(/\s+/).filter((w) => w !== '') : [];
  };
  const sentences = (key: string): string[] => {
    const value = metadata[key];
    return typeof value === 'string' ? value.split(/[;\n]/).filter((x) => x.trim() !== '') : [];
  };
  const { text: body, hidden } = seen(raw);
  return {
    ...{ name, description: plainLine(description, USED), body: body.trim(), hidden },
    ...{ declaredTools: words('xinu-tools'), spaces },
    ...{ when: sentences('xinu-when'), notFor: sentences('xinu-not-for') },
    off: String(metadata['xinu-enabled']) === 'false',
    onlyByName: front['disable-model-invocation'] === true,
  };
}
function frontIn(text: string): { front: Record<string, unknown>; body: string } {
  try {
    return skillFront(text) ?? wrong(`${SKILL_FILE} does not begin with a name and a description`);
  } catch (e) {
    if (e instanceof NotPlain) return wrong(`${SKILL_FILE} cannot be read: ${e.message}`);
    throw e;
  }
}

/** One value for all names and bytes: another file, name or byte gives another one. */
export const digestOf = (files: SkillFiles): string =>
  sha256(
    Buffer.from(
      [...files]
        .map(([path, data]) => `${path}\0${sha256(data)}\n`)
        .sort()
        .join(''),
    ),
  );

const PICTURES = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);
const PLAIN_NAMES = /(?:^|\/)(?:LICEN[CS]E|NOTICE|README)$/;
/** Every file that is not known to be read only. */
export const scriptsIn = (files: SkillFiles): string[] =>
  [...files]
    .filter(([path, data]) => {
      if (data[0] === 0x23 && data[1] === 0x21) return true; // `#!`
      const reads = PICTURES.has(extname(path).toLowerCase()) || PLAIN_NAMES.test(path);
      return (/(?:^|\/)scripts\//.test(path) || !reads) && isScript(`/${path}`);
    })
    .map(([path]) => path)
    .sort();

/** Refuses what is too large to be a written procedure. */
export function requireSize(count: number, bytes: number): void {
  if (count > MAX_FILES) wrong(`it has more than ${MAX_FILES} files`);
  if (bytes > MAX_BYTES) wrong('it has more than 10 MB');
}
