import { available, pathOfTask } from './pick/available.ts';
import type { TaskList, TaskNote } from '@xinu/proto';
import type { HomeRepo } from '../bots/home-repo.ts';
import { type LoggedChange, changesOf } from '../bots/home-log.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { TaskJson } from './schema/types.ts';
import { codesOf } from './teach/codes.ts';
import { cut, spaceOf, taskAt, taskOf, tasksOf } from './teach/files.ts';
import { isOfWords } from './teach/history.ts';
import { isLearned, siteOfFile } from './learned/types.ts';
import { ruleIds, stepIds } from './teach/keep-parts.ts';
import { doesLine, inputWords } from './teach/receipt.ts';
import { ownRule, voiced } from './teach/voice.ts';

const EARLIER = 20;
/** The steps that code learns at the sites change more often than what the owner says, and crowd none of it out. */
const MOST_STEPS = 10;
const line = (s: string): string =>
  s
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.;,]+$/u, '');
const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** How often runs have followed a task, and when last. */
function usedOf(r: Reader, bot: string, task: string): { used: number; lastUsedAt?: number } {
  const row = r
    .prepare('SELECT count(*) AS n, max(created_at) AS at FROM task_runs WHERE bot = ? AND task = ?')
    .get([bot, task]);
  const at = row?.['at'];
  return { used: Number(row?.['n'] ?? 0), ...(typeof at === 'number' ? { lastUsedAt: at } : {}) };
}

/** "What [bot] can do": every task it has, in the owner's words turned to its voice. */
export function listOf(r: Reader, home: HomeRepo, bot: string, spaces: readonly string[]): TaskList {
  const view = available(r, home);
  return {
    bot,
    tasks: tasksOf(view, bot).flatMap((t) => {
      const space = spaceOf(view, bot, t.name);
      if (space === null || !spaces.includes(space)) return [];
      return [
        {
          ...{ name: t.id, title: t.title, when: upper(line(voiced(t.when))), madeBy: t.madeBy, space },
          ...{ line: `${upper(doesLine(t, codesOf(r, space, t)))}.`, ...usedOf(r, bot, t.id) },
        },
      ];
    }),
  };
}

/** The lines of a note in the order in which a person would tell them. */
function linesOf(t: TaskJson, ruleText: (words: string) => string = ownRule): TaskNote['lines'] {
  const [ids, rules] = [stepIds(t.steps), ruleIds(t.rules)];
  return [
    ...t.sources.map((s) => ({
      id: `where:${s.id}`,
      part: 'where' as const,
      text: upper(line(voiced(s.label))),
    })),
    ...t.steps.map((s, i) => ({
      id: `step:${ids[i] ?? ''}`,
      part: 'step' as const,
      text: upper(line(voiced(s.text))),
    })),
    ...t.rules.map((x, i) => ({
      id: `rule:${rules[i] ?? ''}`,
      part: 'rule' as const,
      text: upper(line(ruleText(x.words))),
    })),
    ...t.inputs.map((i) => ({
      ...{ id: `asks:${i.name}`, part: 'asks' as const },
      text: upper(
        i.assume === undefined ? inputWords(i) : `${inputWords(i)}, otherwise ${line(i.assume.words)}`,
      ),
    })),
  ];
}
const folderOfFile = (path: string): string => path.slice(0, path.lastIndexOf('/'));
interface Version {
  change: LoggedChange;
  before: TaskJson | null;
  after: TaskJson;
}
const SHORT = 48;
const byText = (lines: TaskNote['lines']): Map<string, string> =>
  new Map(lines.map((l) => [`${l.part}:${l.text}`, l.text]));
/** What one version changed, in a few words: "Cars at Wayline added". */
function whatOf({ change, before, after }: Version, folder: string): string {
  const site = change.paths.flatMap((p) => (isLearned(p) ? [siteOfFile(p)] : []))[0];
  if (site !== undefined && !isOfWords(change, folder))
    return `${change.verb === 'create' ? 'The way' : change.verb === 'edit' ? 'A new way' : 'An earlier way'} through ${site} ${change.verb === 'revert' ? 'brought back' : 'learned'}`;
  if (before === null && change.verb === 'revert') return 'Brought back';
  if (before === null) return after.madeBy === 'owner' ? 'As you first said it' : 'As it was picked up';
  if (before.title !== after.title) return `Now called ${after.title}`;
  // "Always skip basic economy added": what came is named as it was said.
  const [had, has] = [byText(linesOf(before, voiced)), byText(linesOf(after, voiced))];
  const added = [...has].flatMap(([k, text]) => (had.has(k) ? [] : [text]));
  const gone = [...had].flatMap(([k, text]) => (has.has(k) ? [] : [text]));
  const [one = '', ...more] = added.length > 0 ? added : gone;
  if (one === '') return before.when === after.when ? 'Order changed' : 'When you ask for it changed';
  if (added.length > 0 && gone.length > 0) return `${cut(one, SHORT)} changed`;
  const rest = more.length === 0 ? '' : ` and ${more.length} more`;
  return `${cut(one, SHORT)}${rest} ${added.length > 0 ? 'added' : 'removed'}`;
}

/**
 * The versions of a task that are kept, the newest first, without those in which it was gone, and without those of
 * another one that had its folder before.
 */
function versionsOf(r: Reader, home: HomeRepo, bot: string, { name, id }: TaskJson): Version[] {
  const path = pathOfTask(home.view(r), bot, name);
  let steps = 0;
  let words = 0;
  return changesOf(r, folderOfFile(path), 3 * EARLIER).flatMap((change) => {
    if (!change.paths.includes(path)) {
      if (!change.paths.some(isLearned) || (steps += 1) > MOST_STEPS) return [];
    } else if ((words += 1) > EARLIER + 1) return [];
    const { before, after } = home.sides(r, change.changeId);
    const [was, is] = [before, after].map((view) => {
      const task = taskAt(available(r, home, view), bot, name);
      return task?.id === id ? task : null;
    });
    return is == null ? [] : [{ change, before: was ?? null, after: is }];
  });
}

export function noteOf(
  r: Reader,
  home: HomeRepo,
  bot: string,
  id: string,
  spaces: readonly string[],
): TaskNote {
  const view = available(r, home);
  const task = taskOf(view, bot, id);
  const space = task === null ? null : spaceOf(view, bot, task.name);
  if (task === null || space === null || !spaces.includes(space))
    throw new XinuError('not_found', 'there is no such task');
  const versions = versionsOf(r, home, bot, task);
  const [, ...before] = versions;
  const path = pathOfTask(home.view(r), bot, task.name);
  const version = home.lastChange(r, path)?.changeId ?? '';
  // The version that brought a line, unless it was there from the first.
  const cameIn = new Map<string, number>();
  for (const v of versions) {
    if (v.before === null) break;
    const had = byText(linesOf(v.before));
    for (const key of byText(linesOf(v.after)).keys())
      if (!had.has(key) && !cameIn.has(key)) cameIn.set(key, v.change.at);
  }
  return {
    ...{ bot, name: id, title: task.title, when: upper(line(voiced(task.when))), madeBy: task.madeBy },
    ...{ version, learntAt: Date.parse(task.taughtAt) },
    ...usedOf(r, bot, id),
    lines: linesOf(task).map((l) => {
      const at = cameIn.get(`${l.part}:${l.text}`);
      return at === undefined ? l : { ...l, addedAt: at };
    }),
    earlier: before.map((v) => ({
      ...{ version: v.change.changeId, at: v.change.at, what: whatOf(v, folderOfFile(path)) },
      by: v.change.actor.startsWith('owner') ? ('owner' as const) : ('bot' as const),
    })),
  };
}
