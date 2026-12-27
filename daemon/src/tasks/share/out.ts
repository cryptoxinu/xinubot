import type { Json } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { holds, wordsOnly } from '../../memory/tombstones.ts';
import type { Redactor } from '../../ports.ts';
import { STAND_INS } from '../../vault/file-text.ts';
import type { TaskJson } from '../schema/types.ts';
import { textOf } from '../teach/files.ts';
import { type PlainTask, plainTask } from './plain-task.ts';

export const TASK_FORM = '.xinu-task.json';
/** Shorter ones stand in any text, and say nothing of anybody. */
const LEAST_CHARS = 3;

const stringsIn = (v: Json): string[] =>
  typeof v === 'string'
    ? [v]
    : typeof v !== 'object' || v === null
      ? []
      : Object.entries(v).flatMap(([k, x]) => (Array.isArray(v) ? stringsIn(x) : [k, ...stringsIn(x)]));

/**
 * Whether a file that is to leave holds something of the owner: a value of the vault or the mark that stands for one, or
 * what a row of memory says, in force or not. It names the kind alone, for the answer goes to a bot.
 */
export function personalIn(
  r: Reader,
  o: { redactor: Pick<Redactor, 'redactJson'>; space: string },
  file: Json,
): 'secret' | 'memory' | null {
  const texts = stringsIn(file);
  if (texts.some((x) => x.search(STAND_INS) >= 0)) return 'secret';
  if (o.redactor.redactJson(file, 'provider', { thread: null }).hits.length > 0) return 'secret';
  const said = r
    .prepare('SELECT DISTINCT value, subject FROM facts WHERE space IS NULL OR space = ?')
    .all([o.space])
    .flatMap((x) => [String(x['value']), String(x['subject'])])
    .filter((x) => x !== 'owner' && wordsOnly(x).length >= LEAST_CHARS);
  const all = texts.map((x) => x.toLowerCase()).join('\n');
  return said.some((x) => holds(all, x.toLowerCase())) ? 'memory' : null;
}

interface From {
  redactor: Pick<Redactor, 'redactJson'>;
  space: string;
  at: number;
}
/** A task as it may travel. It throws when even its steps hold something of the owner: a file with a hole is no task. */
export function taskToShare(r: Reader, task: TaskJson, o: From): PlainTask {
  const plain = plainTask(task, { at: o.at });
  const why = personalIn(r, o, plain.task as unknown as Json);
  if (why !== null)
    throw new XinuError(
      'policy_blocked',
      why === 'secret'
        ? 'this task holds something of the vault in its steps, so it does not leave'
        : 'this task holds something in its steps that the owner said of themselves, so it does not leave. Change that step first',
      { reason: why },
    );
  return plain;
}
/** `<name>.xinu-task.json`: a task for another installation (rule 50). Its learned steps are never sent as proved. */
export function taskFileOf(
  r: Reader,
  task: TaskJson,
  o: From,
): { name: string; text: string; left: string[] } {
  const plain = taskToShare(r, task, o);
  const file = {
    ...{ kind: 'xinu-task', v: 1, skill: textOf(plain.task, 'personal') },
    ...{ task: plain.task as unknown as Json, learned: [] },
  };
  return {
    ...{ name: `${plain.task.name}${TASK_FORM}`, left: plain.left },
    text: `${JSON.stringify(file, null, 2)}\n`,
  };
}
