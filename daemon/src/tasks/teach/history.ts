import type { HomeFile, HomeRepo, HomeView } from '../../bots/home-repo.ts';
import { type LoggedChange, changesOf } from '../../bots/home-log.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { TaskJson } from '../schema/types.ts';
import { available, taskFolder } from '../pick/available.ts';
import { folderOf, taskAt } from './files.ts';

const contentOf = (view: HomeView | null, folder: string): Map<string, string> =>
  new Map((view?.list(folder) ?? []).map((path) => [path, view?.read(path) ?? '']));
/** The files that make a folder what it was at another commit. */
export function filesBack(
  now: HomeView | null,
  was: HomeView | null,
  folder: string,
  from = folder,
): HomeFile[] {
  const is = contentOf(now, folder);
  const before = new Map(
    [...contentOf(was, from)].map(([path, text]) => [folder + path.slice(from.length), text]),
  );
  return [...new Set([...is.keys(), ...before.keys()])]
    .filter((path) => is.get(path) !== before.get(path))
    .map((path) => ({ path, text: before.get(path) ?? null }));
}

/** Refuses when another task or skill has the folder now: it would go without a word, and nobody asked for that. */
export function requireOwnFolder(
  now: HomeView | null,
  bot: string,
  name: string,
  id: string,
  folder: string,
): void {
  if (
    (now?.list(folder).length && taskAt(now, bot, name)?.id !== id) ||
    (folder !== folderOf(bot, name) && now?.list(folderOf(bot, name)).length)
  )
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
  { name: task, id: of, folder }: { name: string; id: string; folder: string },
  version?: string,
): TakenBack {
  const [newest] = changesOf(r, folder, 1);
  const id = version ?? newest?.changeId;
  if (id === undefined) throw new XinuError('not_found', 'there is no such task');
  const { change, before, after } = home.sides(r, id);
  if (!change.paths.some((p) => p.startsWith(`${folder}/`)))
    throw new XinuError('not_found', 'this change is of something else');
  const earlier = taskAt(available(r, home, before), bot, task);
  const later = taskAt(available(r, home, after), bot, task);
  if (earlier?.id !== of && later?.id !== of)
    throw new XinuError('not_found', 'this change is of something else');
  const now = home.view(r);
  const visible = available(r, home, now);
  requireOwnFolder(visible, bot, task, of, folder);
  const local = folderOf(bot, task);
  const shared = 'skills/' + task;
  if (change.paths.includes(shared + '/task.json') && change.paths.some((path) => path.startsWith('bots/'))) {
    // Undo a move as a move. A different bot cannot restore another bot's private folder.
    if (
      earlier?.id !== of ||
      later?.id !== of ||
      !change.paths.includes(local + '/task.json') ||
      taskFolder(after, bot, task) !== folder ||
      now?.list(taskFolder(before, bot, task)).length
    )
      throw new XinuError('conflict', 'The task has moved since.');
    const files = home
      .inverse(r, id)
      .files.filter((f) => f.path.startsWith(local + '/') || f.path.startsWith(shared + '/'));
    return { change, files, task: earlier, gone: null };
  }
  const made = earlier === null && later !== null;
  const whole = made || change.changeId === newest?.changeId;
  const files = whole
    ? filesBack(now, before, folder)
    : home.inverse(r, id).files.filter((f) => f.path.startsWith(`${folder}/`));
  if (files.length === 0) throw new XinuError('conflict', 'this change is taken back already');
  const text = files.find((f) => f.path === `${folder}/task.json`);
  const was = taskAt(visible, bot, task);
  const gone = whole ? earlier === null : text?.text === null;
  return {
    ...{ change, files, gone: gone ? was : null },
    task: gone ? null : whole ? earlier : text?.text == null ? was : (JSON.parse(text.text) as TaskJson),
  };
}
