import type { HomeFile, HomeRepo, HomeView } from '../../bots/home-repo.ts';
import { type LoggedChange, changesOf } from '../../bots/home-log.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { TaskJson } from '../schema/types.ts';
import { folderOf, taskAt } from './files.ts';

const contentOf = (view: HomeView | null, folder: string): Map<string, string> =>
  new Map((view?.list(folder) ?? []).map((path) => [path, view?.read(path) ?? '']));
/** The files that make a folder what it was at another commit. */
export function filesBack(now: HomeView | null, was: HomeView | null, folder: string): HomeFile[] {
  const [is, before] = [contentOf(now, folder), contentOf(was, folder)];
  return [...new Set([...is.keys(), ...before.keys()])]
    .filter((path) => is.get(path) !== before.get(path))
    .map((path) => ({ path, text: before.get(path) ?? null }));
}

/** Refuses when another task or skill has the folder now: it would go without a word, and nobody asked for that. */
export function requireOwnFolder(now: HomeView | null, bot: string, name: string, id: string): void {
  if (contentOf(now, folderOf(bot, name)).size > 0 && taskAt(now, bot, name)?.id !== id)
    throw new XinuError('conflict', 'There is a newer task in its place. Forget that one first.');
}

export interface TakenBack {
  change: LoggedChange;
  files: HomeFile[];
  /** The task as it is after it; null when it is gone. */
  task: TaskJson | null;
  /** The task that goes, when it goes. */
  gone: TaskJson | null;
}
/**
 * What takes one change of a task back. The last one leaves the folder byte for byte as it was before it. An older one
 * is taken out of what came later, and `conflict` when that touched the same lines. When the task was made by it, the
 * task goes. `of`: its id, for one that was made later can have the same folder.
 */
export function takeBack(
  home: HomeRepo,
  r: Reader,
  bot: string,
  { name: task, id: of }: { name: string; id: string },
  version?: string,
): TakenBack {
  const folder = folderOf(bot, task);
  const [newest] = changesOf(r, folder, 1);
  const id = version ?? newest?.changeId;
  if (id === undefined) throw new XinuError('not_found', 'there is no such task');
  const { change, before, after } = home.sides(r, id);
  if (!change.paths.some((p) => p.startsWith(`${folder}/`)))
    throw new XinuError('not_found', 'this change is of something else');
  if (![before, after].some((v) => taskAt(v, bot, task)?.id === of))
    throw new XinuError('not_found', 'this change is of something else');
  const now = home.view(r);
  requireOwnFolder(now, bot, task, of);
  const made = taskAt(before, bot, task) === null && taskAt(after, bot, task) !== null;
  const whole = made || change.changeId === newest?.changeId;
  const files = whole
    ? filesBack(now, before, folder)
    : home.inverse(r, id).files.filter((f) => f.path.startsWith(`${folder}/`));
  if (files.length === 0) throw new XinuError('conflict', 'this change is taken back already');
  const text = files.find((f) => f.path === `${folder}/task.json`);
  const was = taskAt(now, bot, task);
  const gone = whole ? taskAt(before, bot, task) === null : text?.text === null;
  return {
    ...{ change, files, gone: gone ? was : null },
    task: gone
      ? null
      : whole
        ? taskAt(before, bot, task)
        : text?.text == null
          ? was
          : (JSON.parse(text.text) as TaskJson),
  };
}
