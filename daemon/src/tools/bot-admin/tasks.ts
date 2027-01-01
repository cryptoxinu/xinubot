import type { BotRecipe, JsonObject, Labels } from '@xinu/proto';
import { draftOfSkill } from '../../skills/vouch.ts';
import { available, pathOfTask } from '../../tasks/pick/available.ts';
import type { Home, HomeFile } from '../../bots/home-repo.ts';
import { textOf as textOfBlob } from '../../bots/import/registry.ts';
import type { ProposalDraft } from '../../bots/proposals.ts';
import type { Roster } from '../../bots/roster.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Redactor } from '../../ports.ts';
import type { BlobStore } from '../../store/index.ts';
import { readTask } from '../../tasks/schema/check.ts';
import type { TaskJson } from '../../tasks/schema/types.ts';
import { MAX_TASK_BYTES, takenFile } from '../../tasks/share/in.ts';
import { taskFileOf } from '../../tasks/share/out.ts';
import { linesOfTask } from '../../tasks/share/page.ts';
import type { PlainTask } from '../../tasks/share/plain-task.ts';
import { spaceOf, takenNames, taskAt, taskFile, textFile, textOf } from '../../tasks/teach/files.ts';
import type { ToolContext } from '../types.ts';

const text = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength });
export const TAKE = {
  type: 'object',
  properties: {
    blob: {
      ...text(64),
      description: 'SHA-256 of a .xinu-task.json file that is in this chat, attached or on a file card',
    },
    reason: text(300),
  },
  required: ['blob', 'reason'],
  additionalProperties: false,
};
export interface TakeArgs {
  blob: string;
  reason: string;
}
type Here = Pick<ToolContext, 'bot' | 'space' | 'threadId' | 'runId'>;

/** One task of a bot as a file. A task of the other space is not there for this chat. */
export function taskFileFrom(
  r: Reader,
  o: { repo: Home; redactor: Pick<Redactor, 'redactJson'>; at: number; mayHear: (path: string) => boolean },
  { bot, task, space }: { bot: string; task: string; space: string },
): ReturnType<typeof taskFileOf> {
  const view = available(r, o.repo);
  const json =
    spaceOf(view, bot, task) === space && o.mayHear(pathOfTask(view, bot, task))
      ? taskAt(view, bot, task)
      : null;
  if (json === null) throw new XinuError('not_found', 'there is no such task here', { field: 'task' });
  return taskFileOf(r, json, { redactor: o.redactor, space, at: o.at });
}

/** Of a bot that is given away: each task in its file, and what else the file is made of. */
export function pageOfRecipe(recipe: BotRecipe): string | null {
  const tasks = recipe.skills.flatMap(({ files }): TaskJson[] => {
    const json = files.find((f) => f.path === 'task.json')?.text;
    return json === undefined ? [] : [readTask(json)];
  });
  if (tasks.length === 0) return null;
  const others = recipe.skills.length - tasks.length;
  return [
    ...['Tasks in this file, with all that it says of them:', ''],
    ...tasks.flatMap((x) => [...linesOfTask(x), '']),
    `Beside them: the settings and the soul of the bot, other skills: ${others}, jobs: ${recipe.automations.length}, notes: ${recipe.memory.notes.length}.`,
    'Your own words for a task, its limits, accounts and past runs stay here.',
  ].join('\n');
}

/** A task that somebody sent, out of its file. */
export const taskIn = async (blobs: BlobStore, blob: string, at: number): Promise<PlainTask> =>
  takenFile(await textOfBlob(blobs, blob, MAX_TASK_BYTES), at);

/** What the owner is asked: the task as it would stand in the folder of this bot, enabled by a signature on this exact text. */
export function draftOfTaken(
  r: Reader,
  o: { repo: Home; roster: Roster },
  { task, left }: PlainTask,
  { bot, space, threadId, runId, reason, blob }: Here & TakeArgs,
): ProposalDraft {
  if (takenNames(o.repo.view(r), bot).has(task.name))
    throw new XinuError('conflict', 'there is a task or a skill of this name already', {
      reason: 'name_taken',
    });
  const files: HomeFile[] = [
    { path: textFile(bot, task.name), text: textOf(task, space) },
    { path: taskFile(bot, task.name), text: `${JSON.stringify(task, null, 2)}\n` },
  ];
  for (const f of files) o.repo.check(f.path, f.text ?? '');
  const labels: Labels = { spaces: [space], private: false, untrusted: true, privateSources: [] };
  const source: JsonObject & { threadId: string } = {
    ...{ import: 'task', taskBlob: blob, bot, by: bot, space, threadId, runId, reason },
    ...(left.length === 0 ? {} : { leftOut: left }),
  };
  return {
    ...draftOfSkill(r, { home: o.repo, roster: o.roster }, files),
    ...{ kind: 'skill', origin: 'imported', tainted: true, labels, source },
    oneLine: `A task from a file: ${task.title}`.slice(0, 200).toWellFormed(),
  };
}
