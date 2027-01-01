import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { XinuError } from '../errors.ts';
import { type Draft, MANIFEST, PACKAGES, folderOf, readDraft } from './manifest.ts';
import type { SystemId } from './rows.ts';

/**
 * A system as its files lie in `home/` now. These very texts are what runs, so an edit between the check and the start
 * changes nothing. Null: nobody can read it as a system.
 */
export function onDisk(home: string, id: SystemId): Draft | null {
  const root = join(home, folderOf(id));
  const read = (path: string): string => {
    if (!lstatSync(join(root, path)).isFile())
      throw new XinuError('invalid_argument', `${path} is no plain file`);
    return readFileSync(join(root, path), 'utf8');
  };
  const inFolder = (folder: string): string[] =>
    lstatSync(join(root, folder), { throwIfNoEntry: false })?.isDirectory() === true
      ? readdirSync(join(root, folder)).map((name) => `${folder}/${name}`)
      : [];
  try {
    const pinned = lstatSync(join(root, PACKAGES), { throwIfNoEntry: false }) === undefined ? [] : [PACKAGES];
    const paths = [...inFolder('src'), ...inFolder('tests'), ...pinned];
    const draft = readDraft(JSON.parse(read(MANIFEST)), Object.fromEntries(paths.map((p) => [p, read(p)])));
    return draft.system.slug === id.slug ? draft : null;
  } catch (e) {
    if (e instanceof XinuError || e instanceof SyntaxError || (e as NodeJS.ErrnoException).code === 'ENOENT')
      return null;
    throw e;
  }
}
