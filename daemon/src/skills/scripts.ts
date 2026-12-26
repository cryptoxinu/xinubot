import type { Reader } from '../engine/rows.ts';
import { itemLine, itemsInForce } from '../policy/signed-items.ts';
import { sha256 } from '../tools/files/hash.ts';
import { scriptsIn } from './folder.ts';
import type { SkillFiles } from './types.ts';

/** What the owner has signed of a script: that these very bytes at this place of this skill may be copied and run. */
export const ALLOWED = 'allow';
/**
 * `skill:shared:trips/scripts/sort.sh@<digest>`. A row for each script and its bytes, so that two changes that wait at
 * once take nothing from each other, and what is taken back is allowed again exactly when it was allowed before.
 */
const KEY =
  /^(skill:(?:bot\/[a-z0-9][a-z0-9-]{0,63}|[a-z0-9][a-z0-9-]{0,63}):[a-z0-9]+(?:-[a-z0-9]+)*)\/([\w./-]{1,300})@([0-9a-f]{64})$/;

export const scriptKey = (skill: string, path: string, digest: string): string =>
  `${skill}/${path}@${digest}`;
export function scriptIn(key: string): { skill: string; path: string; digest: string } | null {
  const [, skill, path, digest] = KEY.exec(key) ?? [];
  return skill === undefined || path === undefined || digest === undefined ? null : { skill, path, digest };
}
/** Whether a name can stand in such a key, and in one line that the owner signs. */
export const hasPlainName = (path: string): boolean => /^[\w./-]{1,300}$/.test(path);

/** The keys of all scripts that the owner's signature lets run now. */
export const allowedScripts = (r: Reader): ReadonlySet<string> =>
  new Set(
    itemsInForce(r, 'thing_setting')
      .filter((i) => i.trust === 'in_force' && i.value === ALLOWED && scriptIn(i.key) !== null)
      .map((i) => i.key),
  );

/** The scripts whose bytes are not those of before. */
export function newScripts(before: SkillFiles, after: SkillFiles): string[] {
  return scriptsIn(after).filter((path) => {
    const [was, is] = [before.get(path), after.get(path)];
    return was === undefined || is === undefined || sha256(was) !== sha256(is);
  });
}

/**
 * How a text ends whose signature lets these scripts run: each of them in full, as a change shows only a part of one that
 * was there, and one line for each that puts it in force. The lines of a script are set in, so none passes for such a line.
 */
export function allowing(skill: string, files: SkillFiles, paths: readonly string[]): string {
  if (paths.length === 0) return '';
  const whole = paths.map((path) => {
    const text = new TextDecoder().decode(files.get(path));
    return `\nThe whole of ${path}:\n${text
      .replace(/\n$/, '')
      .split('\n')
      .map((line) => `    ${line}\n`)
      .join('')}`;
  });
  const lines = paths.map((path) =>
    itemLine(
      'thing_setting',
      scriptKey(skill, path, sha256(files.get(path) ?? new Uint8Array())),
      undefined,
      ALLOWED,
      true,
    ),
  );
  return `${whole.join('')}\nWhen you sign this, these files may be run in the sandbox, as they stand here:\n${lines.join('\n')}\n`;
}
