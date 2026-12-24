import type { InputType, TaskInput, TaskJson, TaskSource } from '../schema/types.ts';
import { voiced } from './voice.ts';

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();
export const listed = (parts: readonly string[]): string =>
  parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1) ?? ''}`;

const PLACED = /\s(?:at|on|from|in|with|via|through|bei|auf|en|chez|sur)\s/iu;
/** "Cars at Rondo", "Kestrel", "Wayline": names alone go with what stands before them. */
function sourceWords(sources: readonly TaskSource[]): string {
  const groups: { labels: string[]; codes: boolean }[] = [];
  for (const s of sources) {
    const label = flat(voiced(s.label)).replace(/^\p{Lu}/u, (c) =>
      /^\p{Lu}/u.test(s.label.trim()) ? c : c.toLowerCase(),
    );
    const last = groups.at(-1);
    const codes = (s.items ?? []).length > 0;
    if (last !== undefined && !PLACED.test(` ${label} `)) {
      last.labels.push(label);
      last.codes ||= codes;
    } else groups.push({ labels: [label], codes });
  }
  const words = groups.map((g) => `${listed(g.labels)}${g.codes ? ' with your codes' : ''}`);
  return words.length === 2 ? listed(words) : words.join(', ');
}
const RESULT: Readonly<Record<TaskJson['result']['form'], string>> = {
  ...{
    comparison: 'then one pick',
    table: 'then one table',
    text: 'then a short answer',
    file: 'then one file',
  },
};
const NAMES: Readonly<Record<InputType, string>> = {
  ...{ place: 'a place', airport: 'an airport', date: 'a date', days: 'dates', number: 'a number' },
  ...{ money: 'an amount', person: 'a name', choice: 'a choice', text: 'a few words' },
};
/** What it is called where the owner is asked for it. */
export function inputWords(i: TaskInput): string {
  if (i.type === 'choice' && i.choices !== undefined && i.choices.length > 0)
    return listed(i.choices).replace(/ and (?=[^ ]+$)/u, ' or ');
  const name = i.name.replaceAll(/[-_]/g, ' ');
  if (['place', 'days', 'date', 'airport'].includes(i.type) && !/ /.test(name)) return NAMES[i.type];
  return /^(?:a|an|the|your)\s/iu.test(name) || /s$/u.test(name)
    ? name
    : `${/^[aeiou]/iu.test(name) ? 'an' : 'a'} ${name}`;
}

/** The short answer that is the receipt. Code makes it from the task, and no model writes a word of it (R-371, point 6). */
export function learntLine(task: TaskJson): string {
  const sources = sourceWords(task.sources);
  const steps = task.steps.length;
  const does =
    sources !== ''
      ? `${sources}, ${RESULT[task.result.form]}`
      : steps > 0
        ? `${flat(voiced(task.steps[0]?.text ?? ''))
            .replace(/[.,;:]+$/u, '')
            .replace(/^\p{Lu}(?=\p{Ll})/u, (c) => c.toLowerCase())}${
            steps > 1 ? ` and ${steps - 1} more ${steps === 2 ? 'step' : 'steps'}` : ''
          }`
        : RESULT[task.result.form].replace(/^then /, '');
  const needs = [...new Set(task.inputs.filter((i) => i.required && i.assume === undefined).map(inputWords))];
  return `Learnt as **${task.title}**: ${does}.${needs.length === 0 ? '' : ` Give me ${listed(needs)}.`}`;
}
