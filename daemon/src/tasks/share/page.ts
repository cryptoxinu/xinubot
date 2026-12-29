import type { Json, JsonObject } from '@xinu/proto';
import { readTask } from '../schema/check.ts';
import type { TaskJson } from '../schema/types.ts';
import { textOf } from '../teach/files.ts';

/** The text of `<name>.xinu-task.json` (rule 50). Learned steps carry no proof or history. */
export function fileText(task: TaskJson): string {
  const { learned = [], ...plain } = task;
  const file = {
    ...{ kind: 'xinu-task', v: 1, skill: textOf(task, 'personal') },
    ...{ task: plain as unknown as Json, learned },
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

const part = (title: string, lines: readonly string[]): string[] =>
  lines.length === 0 ? [] : ['', `${title}:`, ...lines.map((l) => `- ${l}`)];

/** All that a task says which travels, for whoever is about to give it away. */
export function linesOfTask(task: TaskJson): string[] {
  const place = (id: string | undefined): string => {
    const label = task.sources.find((s) => s.id === id)?.label;
    return label === undefined ? '' : ` (${label})`;
  };
  return [
    `${task.title} (${task.name})`,
    ...part(
      task.exact ? 'Steps, in exactly this order' : 'Steps',
      task.steps.map((s) => `${s.text}${place(s.source)}`),
    ),
    ...part(
      'It asks for',
      task.inputs.map((i) => `${i.name}: ${i.type}${i.required ? '' : ', if there is one'}`),
    ),
    ...part(
      'Places',
      task.sources.map((s) => (s.origin === undefined ? s.label : `${s.label}: ${s.origin}`)),
    ),
    ...part(
      'Rules',
      task.rules.map((x) => x.words),
    ),
    ...(task.learned ?? []).map(
      (x) => `Learned steps (unproved) for ${x.host}, version ${x.version}: ${JSON.stringify(x.steps)}`,
    ),
    ...part('Its answer', [[task.result.form, ...(task.result.fields ?? [])].join(', ')]),
  ];
}
/** The page of one task: exactly what goes, and of what stays only the kind. */
export const sharePage = (task: TaskJson, left: readonly string[]): string =>
  [
    'What goes:',
    '',
    ...linesOfTask(task),
    '',
    `And the day that the file was made: ${task.taughtAt.slice(0, 10)}.`,
    ...part('What stays here', [...left, 'your own words for it, its past runs, and when it runs by itself']),
  ].join('\n');

/** The page of a file that says nothing beyond a task; null for any other. */
export function pageOfFile(text: string): string | null {
  try {
    const { task, learned } = JSON.parse(text) as { task?: JsonObject; learned?: unknown[] };
    const read = readTask(JSON.stringify({ ...task, ...(learned?.length ? { learned } : {}) }));
    return fileText(read) === text ? sharePage(read, []) : null;
  } catch {
    return null;
  }
}
