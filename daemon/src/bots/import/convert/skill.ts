import { NotPlain } from '../../../plain-yaml.ts';
import { kindOf } from '../../home-paths.ts';
import type { HomeFile } from '../../home-repo.ts';
import { skillOff } from '../../recipe.ts';
import { skillFront } from '../../skill-front.ts';
import { slugOf } from './identity.ts';

const MOST_FILES = 200;
export interface OldFile {
  /** Below the folder of the task. */
  path: string;
  text: string;
}
/** A task of the old assistant: its text and its files, switched off. A string says why it is none. */
export function skillOf(
  files: readonly OldFile[],
  folder: string,
): { name: string; files: HomeFile[]; left: string[] } | string {
  if (files.length > MOST_FILES) return `it has more than ${MOST_FILES} files`;
  const main = files.find((f) => f.path.toLowerCase() === 'skill.md');
  if (main === undefined) return 'it has no SKILL.md';
  let front: Record<string, unknown> | undefined;
  try {
    front = skillFront(main.text)?.front;
  } catch (e) {
    if (!(e instanceof NotPlain)) throw e;
    return 'its first lines cannot be read';
  }
  const text = (key: string): string => (typeof front?.[key] === 'string' ? front[key].trim() : '');
  if (text('name') === '' || text('description') === '') return 'it says no name or not what it is for';
  if (/[/\\]|\.\./.test(text('name'))) return 'its name leads out of its folder';
  const name = slugOf(text('name')) || slugOf(folder);
  if (name === '') return 'its name has no letter';
  const left: string[] = [];
  const made = files.flatMap((f): HomeFile[] => {
    const isMain = f === main;
    const path = `skills/${name}/${isMain ? 'SKILL.md' : f.path}`;
    if (kindOf(path) === null) {
      left.push(f.path);
      return [];
    }
    return [
      { path, text: isMain ? skillOff(f.text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')) : f.text },
    ];
  });
  return { name, files: made, left };
}
