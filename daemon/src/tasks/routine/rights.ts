import { XinuError } from '../../errors.ts';
import { mcpServer } from '../../policy/settings.ts';
import type { Tool } from '../../tools/types.ts';
import type { TaskJson } from '../schema/types.ts';
import { ACTS } from '../teach/bans.ts';

type Of = Pick<TaskJson, 'title' | 'when' | 'sources' | 'steps' | 'inputs' | 'result'>;

/** What any run needs to end: its card, its one question, and the task itself. None of them reaches anything. */
const ALWAYS: ReadonlySet<string> = new Set(['send_card', 'ask_owner', 'skill', 'tool_search', 'tool_call']);
const WEB: ReadonlySet<string> = new Set(['web_search', 'web_fetch', 'web_check', 'browser']);
/** Tools for something of the owner's, each with the words by which a task speaks of that. */
const NAMED: Readonly<Record<string, RegExp>> = {
  mail: /(?<!\p{L})(?:e-?mails?|mails?|inbox|mailbox)(?!\p{L})/iu,
  calendar: /(?<!\p{L})(?:calendars?|appointments?)(?!\p{L})/iu,
  contacts: /(?<!\p{L})(?:contacts?|address book)(?!\p{L})/iu,
  slack: /(?<!\p{L})slack(?!\p{L})/iu,
  telegram: /(?<!\p{L})telegram(?!\p{L})/iu,
  tracker: /(?<!\p{L})trackers?(?!\p{L})/iu,
  files: /(?<!\p{L})(?:files?|folders?)(?!\p{L})/iu,
  files_write: /(?<!\p{L})(?:files?|folders?)(?!\p{L})/iu,
  doc: /(?<!\p{L})(?:documents?|letters?)(?!\p{L})/iu,
  sheet: /(?<!\p{L})(?:sheets?|spreadsheets?|excel|csv)(?!\p{L})/iu,
  weather: /(?<!\p{L})(?:weather|forecast|rain|temperatures?)(?!\p{L})/iu,
  places: /(?<!\p{L})(?:places|maps?|address(?:es)?|restaurants?|routes?)(?!\p{L})/iu,
};
/** Those that make the file which a task ends with. */
const MAKERS: ReadonlySet<string> = new Set(['doc', 'sheet', 'files_write']);
/** Words of a step that changes something, beside the acts that a rule can forbid. */
const CHANGES =
  /(?<!\p{L})(?:save|write|add|put|update|create|enter|note|store|move|archive|label|mark|rename|upload|share|post|reply|fill|change|remove|cancel)(?!\p{L})/iu;

const wordsOf = (task: Of): string[] => [
  ...[task.title, task.when],
  ...task.sources.map((s) => s.label),
  ...task.steps.map((s) => s.text),
];
const says = (words: readonly string[], form: RegExp): boolean => words.some((w) => form.test(w));

/** Whether each operation that this name stands for only reads. A name that nobody has counts as one that does more. */
function onlyReads(tools: readonly Tool[], name: string, operation: string | null): boolean {
  const all = Object.entries(tools.find((t) => t.name === name)?.operations ?? {});
  const meant = operation === null ? all : all.filter(([op]) => op === operation);
  return meant.length > 0 && meant.every(([, o]) => o.effect === 'read');
}

function why(task: Of, x: string, tools: readonly Tool[]): string | null {
  const server = mcpServer(x);
  if (server !== null)
    return task.sources.some((s) => s.connection === server || `mcp:${s.connection ?? ''}` === server)
      ? null
      : 'none of its places is this connection';
  const [name = '', operation = null] = x.split('.', 2);
  if (ALWAYS.has(name)) return null;
  if (WEB.has(name))
    return task.sources.some((s) => s.origin !== undefined || s.route === 'fetch' || s.route === 'browser')
      ? null
      : 'none of its places is a site';
  if (name === 'memory')
    return task.inputs.some((i) => i.assume?.from === 'memory') && onlyReads(tools, name, operation)
      ? null
      : 'it takes nothing from memory in this way';
  const form = Object.hasOwn(NAMED, name) ? NAMED[name] : undefined;
  if (form === undefined) return 'no task has this';
  if (MAKERS.has(name) && task.result.form === 'file') return null;
  if (!says(wordsOf(task), form)) return 'none of its words speaks of that';
  if (onlyReads(tools, name, operation)) return null;
  // What changes something is named by itself, so that the sheet shows it, and a step has to ask for it.
  if (operation === null) return `it changes things too: name what is needed, as in "${name}.read"`;
  const steps = task.steps.map((s) => s.text);
  return says(steps, CHANGES) || ACTS.some(([act]) => says(steps, act))
    ? null
    : 'none of its steps changes anything';
}

/**
 * A routine never gets more than the task that it comes from: each tool that it asks for has to follow from what the owner
 * taught. The list is closed. What it does not know is refused, and the bot, the signature and the gate judge the rest.
 */
export function requireRights(task: Of, wanted: readonly string[], tools: readonly Tool[]): void {
  for (const x of wanted) {
    const problem = why(task, x, tools);
    if (problem !== null)
      throw new XinuError(
        'invalid_argument',
        `a routine has only what its task uses, and “${task.title}” does not use ${x}: ${problem}`,
        { field: 'tools', reason: 'more_than_its_task' },
      );
  }
}
