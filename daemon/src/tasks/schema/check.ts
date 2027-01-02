import type { Checked } from '../../bots/home-repo.ts';
import { XinuError } from '../../errors.ts';
import { type Act, INPUT_TYPES, type RuleCheck, type TaskJson } from './types.ts';

/** What a task may hold at most (R-371, point 11). */
export const LIMITS = {
  ...{ bytes: 32 * 1024, inputs: 12, sources: 12, steps: 40, rules: 30, notFor: 20 },
  ...{ title: 40, line: 100, words: 2_000, text: 500, name: 64 },
} as const;

type Rule = (v: unknown, at: string) => void;
const wrong = (at: string, why: string): never => {
  throw new XinuError('invalid_argument', `task.json: ${at} ${why}`, { field: at });
};
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const text =
  (max: number, form?: RegExp): Rule =>
  (v, at) => {
    if (typeof v !== 'string' || v.trim() === '') return wrong(at, 'is no text');
    if ([...v].length > max) wrong(at, `is longer than ${max} characters`);
    if (form !== undefined && !form.test(v)) wrong(at, 'has the wrong form');
  };
const whole: Rule = (v, at) => {
  if (!Number.isSafeInteger(v) || Number(v) < 0) wrong(at, 'is no whole number');
};
const yesNo: Rule = (v, at) => {
  if (typeof v !== 'boolean') wrong(at, 'is neither true nor false');
};
const oneOf =
  (...values: readonly unknown[]): Rule =>
  (v, at) => {
    if (!values.includes(v)) wrong(at, 'is none of the known values');
  };
const list =
  (max: number, each: Rule, min = 0): Rule =>
  (v, at) => {
    if (!Array.isArray(v)) return wrong(at, 'is no list');
    if (v.length > max || v.length < min) wrong(at, `has not between ${min} and ${max} entries`);
    v.forEach((x, i) => each(x, `${at}[${i}]`));
  };
const map =
  (each: Rule): Rule =>
  (v, at) => {
    if (!isRecord(v)) return wrong(at, 'has the wrong form');
    if (Object.keys(v).length > 40) wrong(at, 'has too many entries');
    for (const [k, x] of Object.entries(v)) {
      text(LIMITS.name)(k, at);
      each(x, `${at}.${k}`);
    }
  };
/** Exactly these keys; those of `maybe` may be missing. */
const record =
  (must: Record<string, Rule>, maybe: Record<string, Rule> = {}): Rule =>
  (v, at) => {
    if (!isRecord(v)) return wrong(at, 'has the wrong form');
    const prefix = at === '' ? '' : `${at}.`;
    for (const k of Object.keys(v))
      if (!Object.hasOwn(must, k) && !Object.hasOwn(maybe, k)) wrong(`${prefix}${k}`, 'is not known');
    for (const [k, rule] of Object.entries(must)) rule(v[k], `${prefix}${k}`);
    for (const [k, rule] of Object.entries(maybe)) if (v[k] !== undefined) rule(v[k], `${prefix}${k}`);
  };

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ORIGIN = /^https?:\/\/[^\s/?#@]+$/;
const ID = /^[\w-]{1,64}$/;
const id = text(64, ID);
const line = text(LIMITS.text);
const origin = text(255, ORIGIN);
const span = record({ messageId: id, start: whole, end: whole });
const oneAct = oneOf('book', 'buy', 'send', 'submit', 'delete');
/** An older file names one act by itself. */
const act: Rule = (v, at) => (typeof v === 'string' ? oneAct : list(5, oneAct, 1))(v, at);
const field = text(LIMITS.name);

const CHECKS: Readonly<Record<string, Record<string, Rule>>> = {
  ...{ sources_all: {}, codes_all: {}, in_order: {} },
  ...{ never_act: { act }, ask_before: { act } },
  only_sites: { origins: list(12, origin, 1) },
  ...{ never_site: { origin }, ask_site: { origin } },
  account_at: { origin, account: id },
  leave_out: { field, op: oneOf('eq', 'ne', 'gt', 'lt', 'has'), value: line },
  limit: { field, op: oneOf('max', 'min'), value: text(40, /^\d+(?:\.\d+)?(?: [A-Z]{3})?$/) },
  order: { by: list(5, record({ field, dir: oneOf('asc', 'desc') }), 1) },
  must_show: { field },
};
/** Whether something is a check of the closed list. What is not is never kept as one. */
export const ruleCheck: Rule = (v, at) => {
  const kind = isRecord(v) && typeof v['kind'] === 'string' ? v['kind'] : '';
  const fields = Object.hasOwn(CHECKS, kind) ? CHECKS[kind] : undefined;
  if (fields === undefined) return wrong(`${at}.kind`, 'is none of the known checks');
  record({ kind: oneOf(kind), ...fields })(v, at);
};

/** A check with its acts as a list, as an older file or a model may give one alone. */
export function withActs(check: RuleCheck): RuleCheck {
  if (check.kind !== 'never_act' && check.kind !== 'ask_before') return check;
  const given: Act | Act[] = check.act;
  return { kind: check.kind, act: [...new Set([given].flat())] };
}

const action: Rule = (v, at) => {
  if (!isRecord(v)) return wrong(at, 'is no learned step');
  const kind = v['do'];
  const look = { role: field, label: line };
  const shapes: Record<string, Record<string, Rule>> = {
    open: { path: text(500, /^\/(?!\/)[a-zA-Z0-9_./-]*$/) },
    find: { ref: id, ...look },
    type: { ref: id, input: field },
    choose: { ref: id, input: field },
    press_search: { ref: id },
    next_page: { ref: id },
    wait: { forRole: field, forLabel: line, seconds: whole },
    read: { into: field, rowRole: field, cells: map(record(look)) },
    expect: look,
  };
  if (typeof kind !== 'string' || !Object.hasOwn(shapes, kind)) return wrong(at, 'is no learned step');
  record({ do: oneOf(kind), ...shapes[kind] })(v, at);
};
const learned = record({
  host: text(253, /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i),
  version: whole,
  proved: oneOf(false),
  steps: list(LIMITS.steps, action, 1),
});
const ROUTES = ['interface', 'fetch', 'browser', 'tool', 'by_hand'];
const TASK = record(
  {
    v: oneOf(1),
    id: text(30, /^tsk-[0-9a-z]{26}$/),
    name: text(LIMITS.name, NAME),
    title: text(LIMITS.title),
    when: text(LIMITS.text),
    notFor: list(LIMITS.notFor, text(LIMITS.text)),
    inputs: list(
      LIMITS.inputs,
      record(
        { name: field, type: oneOf(...INPUT_TYPES), required: yesNo },
        {
          choices: list(20, text(100)),
          assume: record(
            { from: oneOf('memory', 'calendar', 'trips', 'default'), words: line },
            { value: line },
          ),
        },
      ),
    ),
    sources: list(
      LIMITS.sources,
      record(
        { id, label: line, route: oneOf(...ROUTES) },
        {
          ...{ origin, page: text(500), connection: id, account: id, items: list(20, id) },
          tool: record({ system: id, step: id }),
          fields: map(field),
        },
      ),
    ),
    steps: list(LIMITS.steps, record({ n: whole, text: line, from: list(20, span) }, { source: id })),
    exact: yesNo,
    rules: list(LIMITS.rules, record({ id, words: text(LIMITS.words), from: span }, { check: ruleCheck })),
    result: record(
      { form: oneOf('comparison', 'table', 'text', 'file') },
      { fields: list(30, field), fresh: map(whole) },
    ),
    madeBy: oneOf('owner', 'bot'),
    taughtAt: text(40, /^\d{4}-\d\d-\d\dT[\d:.]+Z$/),
  },
  { tool: record({ system: id }), learned: list(LIMITS.sources, learned) },
);

/** Reads `task.json`. It throws `invalid_argument` with the place that is wrong, and repeats nothing of the text. */
export function readTask(json: string): TaskJson {
  if (Buffer.byteLength(json) > LIMITS.bytes) wrong('the file', `is larger than ${LIMITS.bytes} bytes`);
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    wrong('the file', 'is no JSON');
  }
  TASK(v, '');
  const read = v as TaskJson;
  const rules = read.rules.map((r) => (r.check === undefined ? r : { ...r, check: withActs(r.check) }));
  const task: TaskJson = { ...read, rules };
  for (const recipe of task.learned ?? [])
    for (const step of recipe.steps)
      if ('input' in step && !task.inputs.some((i) => i.name === step.input))
        wrong('learned', 'names no input of this task');
  const known = new Set(task.sources.map((s) => s.id));
  if (known.size < task.sources.length) wrong('sources', 'has two with the same id');
  if (new Set(task.rules.map((r) => r.id)).size < task.rules.length)
    wrong('rules', 'has two with the same id');
  if (task.steps.some((s) => s.source !== undefined && !known.has(s.source)))
    wrong('steps', 'names a place that is not in the task');
  return task;
}

/** The check of a commit: the file is a task, and it is called as its folder is. */
export function checkTask(path: string, json: string): Checked {
  try {
    const task = readTask(json);
    const folder = /\/skills\/([^/]+)\/task\.json$/.exec(`/${path}`)?.[1];
    return folder === task.name
      ? { ok: true }
      : { ok: false, reason: 'task.json: name is not that of its folder' };
  } catch (e) {
    if (e instanceof XinuError) return { ok: false, reason: e.message };
    throw e;
  }
}
