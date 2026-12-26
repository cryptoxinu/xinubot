import type { HomeRepo } from '../../bots/home-repo.ts';
import { XinuError } from '../../errors.ts';
import { SKILL_FILE, digestOf, readSkill } from '../../skills/folder.ts';
import { lineFromName } from '../../skills/listed.ts';
import { settingsOf } from '../../skills/settings.ts';
import { filesAt, skillFolders } from '../../skills/vouch.ts';
import type { Reader } from '../types.ts';

export interface Commit {
  commit: string;
  paths: string[];
}
export const isOfSkill = (path: string): boolean => skillFolders([path]).length > 0;

const FRONT = /^\uFEFF?---[^\S\n]*\n([\s\S]*?)\n---[^\S\n]*(?:\n|$)/;
/** Without one of these a skill would be on that is off, or be shown in a space that is not its own. */
const RIGHTS = new Set([
  ...['name', 'metadata', 'disable-model-invocation'],
  ...['xinu-enabled', 'xinu-spaces', 'xinu-tools'],
]);
/** What stands above the text of a skill: the lines that say something, and those that only say where it is on. */
function above(text: string): { words: string[]; rights: string[]; rest: string } | null {
  const found = FRONT.exec(text);
  if (found === null) return null;
  const [all, front = ''] = found;
  const [words, rights]: [string[], string[]] = [[], []];
  let [top, field] = ['', ''];
  for (const line of front.split('\n')) {
    const [, indent = '', key] = /^(\s*)["']?([^\s"':]+)["']?\s*:/.exec(line) ?? [];
    if (key !== undefined && indent === '') top = key;
    // Further in, only `metadata` has names of its own. Elsewhere it is a sentence that goes on.
    if (key !== undefined && (indent === '' || top === 'metadata')) field = key;
    (RIGHTS.has(field) ? rights : words).push(line);
  }
  return { words, rights, rest: text.slice(all.length) };
}
/** The lines of a skill that say something. Its description stands above its text, unlike the words of a note. */
export function wordsOfSkill(text: string): string[] {
  const parts = above(text);
  return parts === null ? text.split('\n') : [...parts.words, ...parts.rest.split('\n')];
}

const isReadable = (text: string, name: string): boolean => {
  try {
    readSkill(text, name);
    return true;
  } catch (e) {
    if (e instanceof XinuError) return false;
    throw e;
  }
};
/** What is left of a skill, still as one: without its description it would be none, so its name says what it is for. */
export function stillASkill(path: string, was: string, left: string): string {
  const [skill] = skillFolders([path]);
  if (skill === undefined || path !== `${skill.folder}/${SKILL_FILE}`) return left;
  if (left === was || isReadable(left, skill.name) || !isReadable(was, skill.name)) return left;
  const parts = above(left);
  if (parts === null) return left;
  const description = `description: ${JSON.stringify(lineFromName(skill.name))}`;
  return ['---', ...parts.rights, description, '---', parts.rest].join('\n');
}

/**
 * The files of these skills that the owner has signed as their own words, each as it stood then. The signature is for all
 * bytes of a folder, so it is the state in which they are the same.
 */
export function signedSkills(
  r: Reader,
  home: Pick<HomeRepo, 'sides'>,
  paths: readonly string[],
  commits: readonly Commit[],
): { texts: Map<string, string>; commits: Set<string> } {
  const [signed, at] = [new Map<string, string>(), new Set<string>()];
  const folders = skillFolders(paths);
  if (folders.length === 0) return { texts: signed, commits: at };
  const settings = settingsOf(r);
  for (const { folder, key } of folders) {
    const item = settings.get(key);
    const vouched = item?.trust === 'in_force' ? item.value?.vouched : undefined;
    if (vouched === undefined) continue;
    for (const { commit, paths: changed } of commits) {
      if (!changed.some((path) => path.startsWith(`${folder}/`))) continue;
      const files = filesAt(home.sides(r, commit).after, folder);
      if (digestOf(files) !== vouched) continue;
      for (const [path, data] of files) signed.set(`${folder}/${path}`, Buffer.from(data).toString('utf8'));
      at.add(commit);
      break;
    }
  }
  return { texts: signed, commits: at };
}
