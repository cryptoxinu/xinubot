import type { HomeRepo } from '../../bots/home-repo.ts';
import { digestOf } from '../../skills/folder.ts';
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
/** The lines of a skill that say something. Its description stands above its text, unlike the words of a note. */
export function wordsOfSkill(text: string): string[] {
  const found = FRONT.exec(text);
  if (found === null) return text.split('\n');
  const [all, front = ''] = found;
  let [top, field] = ['', ''];
  const above = front.split('\n').filter((line) => {
    const [, indent = '', key] = /^(\s*)["']?([^\s"':]+)["']?\s*:/.exec(line) ?? [];
    if (key !== undefined && indent === '') top = key;
    // Further in, only `metadata` has names of its own. Elsewhere it is a sentence that goes on.
    if (key !== undefined && (indent === '' || top === 'metadata')) field = key;
    return !RIGHTS.has(field);
  });
  return [...above, ...text.slice(all.length).split('\n')];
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
): Map<string, string> {
  const signed = new Map<string, string>();
  const folders = skillFolders(paths);
  if (folders.length === 0) return signed;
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
      break;
    }
  }
  return signed;
}
