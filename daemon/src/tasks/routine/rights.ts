import { XinuError } from '../../errors.ts';
import { mcpServer } from '../../policy/settings.ts';
import type { Tool } from '../../tools/types.ts';
import type { TaskJson } from '../schema/types.ts';

type Of = Pick<TaskJson, 'title' | 'sources' | 'inputs' | 'result'>;

/** What any run needs to end: its card, its one question, and the task itself. None of them reaches anything. */
const ALWAYS: ReadonlySet<string> = new Set(['send_card', 'ask_owner', 'skill', 'tool_search', 'tool_call']);
const WEB: ReadonlySet<string> = new Set(['web_search', 'web_fetch', 'web_check', 'browser']);
/**
 * Tools for something of the owner's. A task names no place for them, so nothing here says that it needs none of them: the
 * sheet shows each, the owner signs it, and the gate judges each use as in any other work.
 */
const OWN: ReadonlySet<string> = new Set([
  ...['mail', 'calendar', 'contacts', 'slack', 'telegram', 'tracker', 'files', 'files_write'],
  ...['doc', 'sheet', 'weather', 'places'],
]);
/** Those that make the file which a task ends with. */
const MAKERS: ReadonlySet<string> = new Set(['doc', 'sheet', 'files_write']);

/** Whether each operation that this name stands for only reads. A name that nobody has counts as one that does more. */
function onlyReads(tools: readonly Tool[], name: string, operation: string | null): boolean {
  const all = Object.entries(tools.find((t) => t.name === name)?.operations ?? {});
  const meant = operation === null ? all : all.filter(([op]) => op === operation);
  return meant.length > 0 && meant.every(([, o]) => o.effect === 'read');
}

/** `changed`: the same for the owner of a routine that worked until its task was changed. */
interface Problem {
  why: string;
  changed?: string;
}
function problemOf(task: Of, x: string, tools: readonly Tool[]): Problem | null {
  const server = mcpServer(x);
  if (server !== null)
    return task.sources.some((s) => s.connection === server || `mcp:${s.connection ?? ''}` === server)
      ? null
      : {
          why: 'none of its places is this connection',
          changed: 'It has no place at a connection any more that this routine uses.',
        };
  const [name = '', operation = null] = x.split('.', 2);
  if (ALWAYS.has(name)) return null;
  if (WEB.has(name))
    return task.sources.some((s) => s.origin !== undefined || s.route === 'fetch' || s.route === 'browser')
      ? null
      : {
          why: 'none of its places is a site',
          changed: 'It has no site any more, and this routine looks at sites.',
        };
  if (name === 'memory')
    return task.inputs.some((i) => i.assume?.from === 'memory') && onlyReads(tools, name, operation)
      ? null
      : {
          why: 'it takes nothing from memory in this way',
          changed: 'It takes nothing from memory any more, and this routine reads there.',
        };
  if (!OWN.has(name)) return { why: 'no task has this' };
  if (MAKERS.has(name) && task.result.form === 'file') return null;
  // What changes something is named by itself, so that the sheet shows it.
  return operation !== null || onlyReads(tools, name, operation)
    ? null
    : {
        why: `it changes things too: name what is needed, as in "${name}.read"`,
        changed: 'It does not end with a file any more, and this routine makes one.',
      };
}

/**
 * What a routine may ask for, by the places and the tools of the task that it comes from and never by its words: a site, a
 * connection and memory have to be a part of the task. The list is closed. What it does not know is refused, and the bot,
 * the signature and the gate judge the rest.
 */
export function requireRights(task: Of, wanted: readonly string[], tools: readonly Tool[]): void {
  for (const x of wanted) {
    const problem = problemOf(task, x, tools);
    if (problem !== null)
      throw new XinuError(
        'invalid_argument',
        `a routine has only what its task uses, and “${task.title}” does not use ${x}: ${problem.why}`,
        {
          ...{ field: 'tools', reason: 'more_than_its_task' },
          ...(problem.changed === undefined ? {} : { changed: problem.changed }),
        },
      );
  }
}
