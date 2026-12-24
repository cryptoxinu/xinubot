import { chmodSync, existsSync, lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Labels, Origin } from '@xinu/proto';
import { type Workspace, unlock } from '../engine/workspace.ts';
import { diskError } from '../errors.ts';
import { sha256 } from '../tools/files/hash.ts';
import type { SkillFiles } from './types.ts';

/** The folder of all copies, from the `files/` of a run. */
const FOLDER = 'skills';
/** No name and no id of a source holds a point, so two skills never share a folder. */
export const rootOf = (qualifiedName: string): string => `${FOLDER}/${qualifiedName.replace(':', '.')}`;

/**
 * Puts the files of a skill into the workspace of a run, to be read and not changed. A copy from before gives way, and
 * so does a link that a command may have left at this place: nothing is written through one.
 */
export async function copySkill(
  workspaces: Workspace,
  runId: string,
  o: { root: string; files: SkillFiles; origin: Origin; labels: Labels },
): Promise<void> {
  const base = join(await workspaces.open(runId), 'files');
  const [above, root] = [join(base, FOLDER), join(base, o.root)];
  try {
    if (lstatSync(above, { throwIfNoEntry: false })?.isDirectory() === false) rmSync(above);
    mkdirSync(above, { recursive: true, mode: 0o700 });
    if (lstatSync(root, { throwIfNoEntry: false })?.isDirectory() === true) unlock(root);
    rmSync(root, { recursive: true, force: true });
    mkdirSync(root, { mode: 0o700 });
    workspaces.note(
      runId,
      ...[...o.files].map(([path, data]) => ({
        ...{ relPath: join('files', o.root, path), sha256: sha256(data) },
        ...{ origin: o.origin, labels: o.labels },
      })),
    );
    const folders = new Set([root]);
    for (const [path, data] of o.files) {
      const at = join(root, path);
      for (let up = dirname(at); up !== root; up = dirname(up)) folders.add(up);
      if (!existsSync(dirname(at))) mkdirSync(dirname(at), { recursive: true, mode: 0o700 });
      writeFileSync(at, data, { flag: 'wx', mode: 0o400 });
    }
    for (const folder of folders) chmodSync(folder, 0o500);
  } catch (e) {
    throw diskError(e);
  }
}
