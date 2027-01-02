import type { HomeFile, HomeView } from '../../bots/home-repo.ts';
import { XinuError } from '../../errors.ts';
import { LIMITS, readTask } from '../schema/check.ts';
import type { TaskJson } from '../schema/types.ts';

export const rootOf = (bot: string): string => `bots/${bot}/skills/`;
export const folderOf = (bot: string, task: string): string => `${rootOf(bot)}${task}`;
export const taskFile = (bot: string, task: string): string => `${folderOf(bot, task)}/task.json`;
export const textFile = (bot: string, task: string): string => `${folderOf(bot, task)}/SKILL.md`;

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();
export const cut = (s: string, max: number): string => {
  const all = [...flat(s)];
  return all.length <= max
    ? all.join('')
    : `${all
        .slice(0, max - 1)
        .join('')
        .replace(/\s+\S*$/u, '')}…`;
};

/** `SKILL.md` of a task: the owner's words in their order, and headings. Its first line is what the index shows. */
export function textOf(task: TaskJson, space: string): string {
  const line = (s: string): string => `- ${flat(s)}`;
  const part = (title: string, lines: string[]): string[] =>
    lines.length === 0 ? [] : ['', `## ${title}`, '', ...lines];
  return [
    ...['---', `name: ${task.name}`, `description: ${JSON.stringify(cut(task.when, LIMITS.line))}`],
    ...[
      'metadata:',
      '  xinu-task: "1"',
      `  xinu-spaces: ${space}`,
      '---',
      `# ${flat(task.title)}`,
      '',
      flat(task.when),
    ],
    ...part(
      'Where',
      task.sources.map((s) => line(s.origin === undefined ? s.label : `${s.label} (${s.origin})`)),
    ),
    ...part(
      task.exact ? 'Steps, in exactly this order' : 'Steps',
      task.steps.map((s) => `${s.n}. ${flat(s.text)}`),
    ),
    ...part(
      'Rules of the owner',
      task.rules.map((r) => line(r.words)),
    ),
    ...part('Not for', task.notFor.map(line)),
    '',
  ].join('\n');
}
export const filesOf = (bot: string, task: TaskJson, space: string): HomeFile[] => [
  { path: textFile(bot, task.name), text: textOf(task, space) },
  { path: taskFile(bot, task.name), text: `${JSON.stringify(task, null, 2)}\n` },
];

/** A task that is there; null when there is none of this name, or its file is broken. */
export const taskAt = (view: HomeView | null, bot: string, name: string): TaskJson | null =>
  taskIn(view, folderOf(bot, name));
/** The same by its folder, which is that of one bot or of all. */
export function taskIn(view: HomeView | null, folder: string): TaskJson | null {
  const json = view?.read(`${folder}/task.json`) ?? null;
  if (json === null) return null;
  try {
    return readTask(json);
  } catch (e) {
    if (e instanceof XinuError) return null;
    throw e;
  }
}
/** The space of a task, from the first lines of its text. */
export const spaceOf = (view: HomeView | null, bot: string, name: string): string | null =>
  spaceIn(view?.read(textFile(bot, name)) ?? '');
export const spaceIn = (text: string): string | null => /^ {2}xinu-spaces: (\S+)$/mu.exec(text)?.[1] ?? null;
/** The tasks of a bot in one space, by name. */
export function tasksOf(view: HomeView | null, bot: string, space?: string): TaskJson[] {
  if (view === null) return [];
  return namesOf(view, bot)
    .filter((name) => space === undefined || spaceOf(view, bot, name) === space)
    .flatMap((name) => taskAt(view, bot, name) ?? []);
}
/** The names of a bot's tasks, also of one whose file nobody can read. */
const namesOf = (view: HomeView, bot: string): string[] =>
  view
    .list(rootOf(bot))
    .flatMap((path) => /^bots\/[^/]+\/skills\/([^/]+)\/task\.json$/.exec(path)?.[1] ?? []);
/** Whether this task may be there in a file that cannot be read. One that the owner has taken away is not. */
export function isUnreadable(view: HomeView, bot: string, id: string): boolean {
  return namesOf(view, bot).some((name) => {
    if (taskAt(view, bot, name) !== null) return false;
    try {
      const found = JSON.parse(view.read(taskFile(bot, name)) ?? '') as { id?: unknown } | null;
      return typeof found?.id !== 'string' || found.id === id;
    } catch {
      return true;
    }
  });
}
/** A task by its id, under whatever name its folder has. */
export const taskOf = (view: HomeView | null, bot: string, id: string): TaskJson | null =>
  tasksOf(view, bot).find((t) => t.id === id) ?? null;
export const takenNames = (view: HomeView | null, bot: string): Set<string> =>
  new Set((view?.list(rootOf(bot)) ?? []).map((path) => path.slice(rootOf(bot).length).split('/')[0] ?? ''));
