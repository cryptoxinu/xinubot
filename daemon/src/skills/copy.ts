import {
  type Stats,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { Labels, Origin } from '@xinu/proto';
import { type Workspace, unlock } from '../engine/workspace.ts';
import { XinuError, diskError } from '../errors.ts';
import { sha256 } from '../tools/files/hash.ts';
import type { SkillFiles } from './types.ts';

/** The folder of all copies, from the `files/` of a run. */
const FOLDER = 'skills';
/** No name and no id of a source holds a point, so two skills never share a folder. */
export const rootOf = (qualifiedName: string): string => `${FOLDER}/${qualifiedName.replace(':', '.')}`;

const at = (path: string): Stats | undefined => lstatSync(path, { throwIfNoEntry: false });
/** Whether a plain file that can be written stands at this path or below it. No copy of ours can be, not even half of one. */
function holdsWork(path: string): boolean {
  const s = at(path);
  if (s?.isDirectory() === true) return readdirSync(path).some((name) => holdsWork(join(path, name)));
  return s?.isFile() === true && (s.mode & 0o222) !== 0;
}

const inTheWay = (path: string): XinuError =>
  new XinuError(
    'conflict',
    `not loaded: files of this conversation stand at ${path}, where the copy of the skill goes. Move them to another name, then load the skill again`,
  );

/**
 * Puts the files of a skill into the workspace of a run, to be read and not changed. A copy from before gives way, and
 * so does a link that a command may have left at this place: nothing is written through one. What the bot itself has
 * made there stays, and it is told to move it: loading only reads, so it deletes no work and gives none another name.
 */
export async function copySkill(
  workspaces: Workspace,
  runId: string,
  o: { root: string; files: SkillFiles; origin: Origin; labels: Labels },
): Promise<void> {
  const base = join(await workspaces.open(runId), 'files');
  const [above, root] = [join(base, FOLDER), join(base, o.root)];
  try {
    if (at(above)?.isDirectory() === false) {
      if (holdsWork(above)) throw inTheWay(FOLDER);
      rmSync(above);
    }
    mkdirSync(above, { recursive: true, mode: 0o700 });
    if (at(root)?.isDirectory() === true) unlock(root);
    if (holdsWork(root)) throw inTheWay(o.root);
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
      const to = join(root, path);
      for (let up = dirname(to); up !== root; up = dirname(up)) folders.add(up);
      if (!existsSync(dirname(to))) mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
      writeFileSync(to, data, { flag: 'wx', mode: 0o400 });
    }
    for (const folder of folders) chmodSync(folder, 0o500);
  } catch (e) {
    throw diskError(e);
  }
}
