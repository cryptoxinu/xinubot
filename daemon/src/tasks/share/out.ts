import type { Json } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { holds, wordsOnly } from '../../memory/tombstones.ts';
import type { Redactor } from '../../ports.ts';
import { STAND_INS } from '../../vault/file-text.ts';
import { checksOf } from '../rules/held.ts';
import type { TaskJson } from '../schema/types.ts';
import { fileText, sharePage } from './page.ts';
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
  ownerText?: readonly string[],
): 'secret' | 'memory' | 'address' | null {
  const texts = stringsIn(file);
  if (texts.some((x) => x.search(STAND_INS) >= 0)) return 'secret';
  if (o.redactor.redactJson(file, 'provider', { thread: null }).hits.length > 0) return 'secret';
  const said = r
    .prepare('SELECT DISTINCT value, subject FROM facts WHERE space IS NULL OR space = ?')
    .all([o.space])
    .flatMap((x) => [String(x['value']), String(x['subject'])])
    .filter((x) => x !== 'owner' && wordsOnly(x).length >= LEAST_CHARS);
  const all = (ownerText ?? texts).map((x) => x.toLowerCase()).join('\n');
  if (said.some((x) => holds(all, x.toLowerCase()))) return 'memory';
  return texts.some((x) => REACHES.test(x)) ? 'address' : null;
}
/**
 * What the task keeps here because it is a value of its owner. A step can say it once more, and then the step stays too:
 * nobody can take it out of the sentence and leave a step that is right.
 */
function valuesOf(task: TaskJson): string[] {
  const limits = task.rules
    .flatMap((rule) => checksOf(rule, task.sources))
    .flatMap((c) => (c.kind === 'limit' || c.kind === 'leave_out' ? [c.value] : []));
  return [
    ...task.inputs.flatMap((i) => [...(i.choices ?? []), i.assume?.value ?? '']),
    ...task.sources.flatMap((s) => [s.account ?? '', s.connection ?? '', ...(s.items ?? [])]),
    // "4711 EUR" is told by its figure alone as well.
    ...limits.flatMap((v) => [v, ...(v.match(/\p{N}+(?:[.,]\p{N}+)*/gu) ?? [])]),
  ].filter((v) => v.trim() !== '');
}
/** Free text that survives export. Generated numbering, labels and rule templates aren't owner values. */
function retainedWords(task: TaskJson): string[] {
  const checks = task.rules.flatMap(({ check }): string[] => {
    if (!check) return [];
    if ('origin' in check) return [check.origin];
    if ('origins' in check) return check.origins;
    if ('field' in check) return [check.field];
    return check.kind === 'order' ? check.by.map((b) => b.field) : [];
  });
  const learned = (task.learned ?? []).flatMap(({ host, steps }) => [
    host,
    ...steps.flatMap((step) =>
      Object.entries(step).flatMap(([key, value]) => {
        if (key === 'do') return [];
        if (typeof value === 'string') return [value];
        return key === 'cells' && step.do === 'read'
          ? Object.entries(step.cells).flatMap(([name, cell]) => [name, cell.role, cell.label])
          : [];
      }),
    ),
  ]);
  return [
    task.name,
    task.title,
    ...task.steps.map((s) => s.text),
    ...task.inputs.map((i) => i.name),
    ...task.sources.flatMap((s) => s.origin ?? []),
    ...(task.result.fields ?? []),
    ...checks,
    ...learned,
  ];
}
const WHY = {
  secret: 'something of the vault',
  memory: 'something that the owner said of themselves',
  address: 'an address, an account or a long number',
  value: 'a value of yours that stays here, as a limit or a choice',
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
  const file: Json = Object.fromEntries(words);
  const said = retainedWords(plain.task).map((x) => x.toLowerCase());
  const why =
    personalIn(r, o, file, said) ??
    (valuesOf(task).some((v) =>
      said.some((text) =>
        wordsOnly(v) === '' ? text.includes(v.toLowerCase()) : holds(text, v.toLowerCase()),
      ),
    )
      ? 'value'
      : null);
  if (why !== null)
    throw new XinuError(
      'policy_blocked',
      `this task holds ${WHY[why]} in its name or its steps, so it does not leave. Change that first`,
      { reason: why },
    );
  return plain;
}
/** `<name>.xinu-task.json`: a task for another installation (rule 50), and the page that says what is in it. */
export function taskFileOf(
  r: Reader,
  task: TaskJson,
  o: From,
): { name: string; text: string; page: string; left: string[] } {
  const plain = taskToShare(r, task, o);
  return {
    ...{ name: `${plain.task.name}${TASK_FORM}`, left: plain.left },
    ...{ text: fileText(plain.task), page: sharePage(plain.task, plain.left) },
  };
}
