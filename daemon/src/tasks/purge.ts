import type { MessageBlock } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { LIMITS, readTask } from './schema/check.ts';
import type { TaskJson } from './schema/types.ts';
import { saidIn } from './teach/said.ts';

/** What messages have taught: the tasks that they made or changed, and the words of theirs that became something. */
export interface TaughtBy {
  tasks: ReadonlySet<string>;
  words: string[];
}
/** A task and a rule hold a part of a message, so a search for the whole of it does not find them (R-528). */
export function taughtBy(r: Reader, refs: readonly string[]): TaughtBy {
  const rows = r
    .prepare(
      `SELECT t.message_id, t.from_at, t.to_at, t.task, m.blocks FROM taught t JOIN messages m ON m.id = t.message_id
       WHERE t.message_id IN (SELECT value FROM json_each(?)) AND t.state IN ('done', 'asked')`,
    )
    .all([JSON.stringify(refs)]);
  return {
    tasks: new Set(rows.flatMap((x) => (typeof x['task'] === 'string' ? [x['task']] : []))),
    words: rows.flatMap((x) => {
      const { words } = saidIn(String(x['message_id']), JSON.parse(String(x['blocks'])) as MessageBlock[]);
      const said = words.slice(Number(x['from_at']), Number(x['to_at'])).trim();
      return said === '' ? [] : [said];
    }),
  };
}

/** The folder of a skill that a file is in. */
export const skillOf = (path: string): string | null =>
  /^bots\/[^/]+\/skills\/[^/]+(?=\/)/u.exec(path)?.[0] ?? null;
export function taskIn(path: string, text: string): TaskJson | null {
  if (!/^bots\/[^/]+\/skills\/[^/]+\/task\.json$/u.test(path)) return null;
  try {
    return readTask(text);
  } catch (e) {
    if (e instanceof XinuError) return null;
    throw e;
  }
}
/** The owner's words in a task, each by itself, as they stand in other places too: on a receipt, in the index of the skills. */
export const wordsOf = (t: TaskJson): string[] => [
  ...[
    t.title,
    t.name,
    t.when,
    [...t.when]
      .slice(0, LIMITS.line - 1)
      .join('')
      .replace(/\s+\S*$/u, ''),
  ],
  ...t.steps.map((s) => s.text),
  ...t.rules.map((x) => x.words),
];
