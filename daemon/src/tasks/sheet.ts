import type { TaskList, TaskNote } from '@xinu/proto';
import type { HomeRepo } from '../bots/home-repo.ts';
import { changesOf } from '../bots/home-log.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { TaskJson } from './schema/types.ts';
import { folderOf, spaceOf, taskAt, taskFile, tasksOf } from './teach/files.ts';
import { inputWords } from './teach/receipt.ts';
import { voiced } from './teach/voice.ts';

const EARLIER = 20;
const line = (s: string): string =>
  s
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.;,]+$/u, '');
const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** "What [bot] can do": every task it has, in the owner's words turned to its voice. */
export function listOf(r: Reader, home: HomeRepo, bot: string, spaces: readonly string[]): TaskList {
  const view = home.view(r);
  const used = r.prepare('SELECT max(created_at) AS at FROM task_runs WHERE bot = ? AND task = ?');
  return {
    bot,
    tasks: tasksOf(view, bot).flatMap((t) => {
      const space = spaceOf(view, bot, t.name);
      if (space === null || !spaces.includes(space)) return [];
      const at = used.get([bot, t.name])?.['at'];
      return [
        {
          ...{ name: t.name, title: t.title, when: upper(line(voiced(t.when))), madeBy: t.madeBy, space },
          ...(typeof at === 'number' ? { lastUsedAt: at } : {}),
        },
      ];
    }),
  };
}

/** The lines of a note in the order in which a person would tell them. */
function linesOf(t: TaskJson): TaskNote['lines'] {
  return [
    ...t.sources.map((s) => ({
      id: `where:${s.id}`,
      part: 'where' as const,
      text: upper(line(voiced(s.label))),
    })),
    ...t.steps.map((s) => ({ id: `step:${s.n}`, part: 'step' as const, text: upper(line(voiced(s.text))) })),
    ...t.rules.map((x) => ({
      id: `rule:${x.id}`,
      part: 'rule' as const,
      text: upper(line(voiced(x.words))),
    })),
    ...t.inputs.map((i) => ({
      ...{ id: `asks:${i.name}`, part: 'asks' as const },
      text: upper(
        i.assume === undefined ? inputWords(i) : `${inputWords(i)}, otherwise ${line(i.assume.words)}`,
      ),
    })),
  ];
}
export function noteOf(
  r: Reader,
  home: HomeRepo,
  bot: string,
  name: string,
  spaces: readonly string[],
): TaskNote {
  const view = home.view(r);
  const task = taskAt(view, bot, name);
  const space = spaceOf(view, bot, name);
  if (task === null || space === null || !spaces.includes(space))
    throw new XinuError('not_found', 'there is no such task');
  const [now, ...before] = changesOf(r, folderOf(bot, name), EARLIER + 1);
  return {
    ...{ bot, name, title: task.title, when: upper(line(voiced(task.when))), madeBy: task.madeBy },
    version: now?.changeId ?? '',
    lines: linesOf(task),
    earlier: before
      .filter(
        (c) =>
          c.paths.includes(taskFile(bot, name)) &&
          taskAt(home.sides(r, c.changeId).after, bot, name) !== null,
      )
      .map((c) => ({
        version: c.changeId,
        at: c.at,
        by: c.actor.startsWith('owner') ? ('owner' as const) : ('bot' as const),
      })),
  };
}
