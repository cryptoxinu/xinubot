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

/** A mail address, a name on a service, or as many figures as a phone, a card, an account or a full date has. */
const REACHES =
  /[^\s@]+@[^\s@]+\.\p{L}{2,}|(?<![\p{L}\p{N}@])@[\p{L}\p{N}_.-]{2,}|\p{N}(?:[\s()./-]?\p{N}){6,}/u;

/**
 * Whether a file that is to leave holds something of the owner: a value of the vault or the mark that stands for one, what
 * a row of memory says, in force or not, or how somebody is reached. It names the kind alone, for the answer goes to a bot.
 */
export function personalIn(
  r: Reader,
  o: { redactor: Pick<Redactor, 'redactJson'>; space: string },
  file: Json,
): 'secret' | 'memory' | 'address' | null {
  const texts = stringsIn(file);
  if (texts.some((x) => x.search(STAND_INS) >= 0)) return 'secret';
  if (o.redactor.redactJson(file, 'provider', { thread: null }).hits.length > 0) return 'secret';
  const said = r
    .prepare('SELECT DISTINCT value, subject FROM facts WHERE space IS NULL OR space = ?')
    .all([o.space])
    .flatMap((x) => [String(x['value']), String(x['subject'])])
    .filter((x) => x !== 'owner' && wordsOnly(x).length >= LEAST_CHARS);
  const all = texts.map((x) => x.toLowerCase()).join('\n');
  if (said.some((x) => holds(all, x.toLowerCase()))) return 'memory';
  return texts.some((x) => REACHES.test(x)) ? 'address' : null;
}
const WHY = {
  secret: 'something of the vault',
  memory: 'something that the owner said of themselves',
  address: 'an address, an account or a long number',
} as const;

interface From {
  redactor: Pick<Redactor, 'redactJson'>;
  space: string;
  at: number;
}
/** A task as it may travel. It throws when even its steps hold something of the owner: a file with a hole is no task. */
export function taskToShare(r: Reader, task: TaskJson, o: From): PlainTask {
  const plain = plainTask(task, { at: o.at });
  // Its id and its day are made by code, and hold as many figures as an account has.
  const words = Object.entries(plain.task).filter(([field]) => field !== 'id' && field !== 'taughtAt');
  const why = personalIn(r, o, Object.fromEntries(words) as unknown as Json);
  if (why !== null)
    throw new XinuError(
      'policy_blocked',
      `this task holds ${WHY[why]} in its name or its steps, so it does not leave. Change that first`,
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
