import type { Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { secretsIn } from '../../redact/pattern-redactor.ts';
import { STEPS, type Step, parseCron } from '../../scheduler/cron.ts';
import { MAX_NAME, isLine, isToolName } from '../bot-file.ts';
import { type SaidLook, colourIn, shapeIn } from '../look.ts';
import { isSlug } from '../names.ts';
import { isSkillName } from '../../skills/folder.ts';
import { readTask } from '../../tasks/schema/check.ts';
import { STAND_INS } from '../../vault/file-text.ts';

/** A skill in words, or a task that the owner taught, without what is of its owner alone (`tasks/share/`). */
export type SharedSkill =
  { name: string; description: string; text: string } | { name: string; task: JsonObject };
/** A prompt by the clock. It says no zone, no account, no permission and not whether it is on. */
export interface SharedRoutine {
  slug: string;
  name: string;
  prompt: string;
  cron: string;
  nth?: number[];
  step?: Step;
  tools: string[];
}
/**
 * All that a bot can take along to somebody else. It is a list of what goes and not of what stays: there is no field for a
 * memory, a note, a talk, an account, a permission, a picture or a file, so none of them can travel, whoever wrote it.
 */
export interface Blueprint {
  v: typeof VERSION;
  name: string;
  role: string;
  look: Pick<SaidLook, 'shape' | 'colour'>;
  soul: string;
  /** `provider/model`, for whoever reads it. Nothing sets it, as it would spend the money of somebody else. */
  model?: string;
  /** What somebody could begin with. */
  starters: string[];
  tools: string[];
  skills: SharedSkill[];
  routines: SharedRoutine[];
}
export const VERSION = 1;

/** Why a text is no shared bot. An app has its own words for each. */
export type Unfit = 'no_link' | 'many_links' | 'newer' | 'damaged' | 'too_large' | 'malformed' | 'secret';
export const unfit = (reason: Unfit, why: string): never => {
  throw new XinuError('invalid_argument', why, { field: 'text', reason });
};
const malformed = (at: string, why: string): never =>
  unfit('malformed', `this is no shared bot: ${at} ${why}`);

export const LIMITS = {
  ...{ role: 100, soul: 2000, starters: 6, starter: 200, tools: 20 },
  ...{ skills: 20, skill: 20_000, routines: 20, routine: 80, prompt: 8000 },
} as const;
const [MOST_DEEP, MOST_PARTS] = [12, 20_000];

/**
 * The tools that a shared bot may ask to use. In the mode `ask` each use with an effect outside is a question. What makes
 * bots, puts code to work or belongs to one connection of the sender is not on it.
 */
const ASKS: ReadonlySet<string> = new Set([
  ...['browser', 'calendar', 'draft_message', 'files_write', 'mail', 'reminders', 'schedule'],
]);
/** Besides, what only reads, for a routine, which names each of its tools. */
const READS: ReadonlySet<string> = new Set([
  ...['memory', 'tracker', 'web_check', 'web_fetch', 'web_search'],
]);
const familyOf = (tool: string): string => tool.split('.')[0] ?? tool;
export const mayAsk = (tool: string): boolean => ASKS.has(familyOf(tool));
export const mayUse = (tool: string): boolean => mayAsk(tool) || READS.has(familyOf(tool));
export const ASKS_ALL = [...ASKS];

/**
 * Signs that nobody sees: they could turn a line around, or hide words in a text that the owner reads before they sign.
 * The two joiners and the two selectors of a picture stay, as Persian and many emoji are written with them. No more than two
 * of them ever stand together, and a longer row could spell something.
 */
const UNSEEN =
  /[[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]--[\ufe0e-\ufe0f\u200c-\u200d\n\t]]|[\ufe0e-\ufe0f\u200c-\u200d]{3,}/gv;
export const withoutUnseen = (text: string): string => text.replace(/\r\n?/g, '\n').replace(UNSEEN, '');
const hasUnseen = (text: string): boolean => text.search(UNSEEN) >= 0;

/** Names by which a careless reader would change every object of the program. */
const POISON: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** Every text in it, once it is known to be neither deep nor large nor written to be read in two ways. */
function textsIn(given: unknown): string[] {
  const texts: string[] = [];
  let parts = 0;
  const walk = (v: unknown, deep: number): void => {
    if (deep > MOST_DEEP || ++parts > MOST_PARTS) malformed('it', 'has too many parts');
    if (typeof v === 'string') {
      if (hasUnseen(v)) malformed('a text', 'holds signs that nobody sees');
      // It would name an item in the vault of whoever adds the bot.
      if (v.search(STAND_INS) >= 0) malformed('a text', 'names an item of a vault');
      texts.push(v);
    } else if (typeof v === 'number') {
      // Nothing in a shared bot is counted in parts, and the sum of a file is made of whole numbers alone.
      if (!Number.isSafeInteger(v)) malformed('a number', 'is not whole');
    } else if (Array.isArray(v)) for (const x of v) walk(x, deep + 1);
    else if (typeof v === 'object' && v !== null)
      for (const [key, x] of Object.entries(v)) {
        if (POISON.has(key)) malformed('a field', 'has a name that no shared bot has');
        walk(key, deep + 1);
        walk(x, deep + 1);
      }
  };
  walk(given, 0);
  return texts;
}

/** An object with these fields and no other one. */
function fields(v: unknown, at: string, must: readonly string[], may: readonly string[] = []): JsonObject {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return malformed(at, 'is no object');
  const keys = Object.keys(v);
  if (keys.some((k) => !must.includes(k) && !may.includes(k)))
    malformed(at, 'has a field that is not known here');
  if (must.some((k) => !keys.includes(k))) malformed(at, 'is not whole');
  return v as JsonObject;
}
function list<T>(v: Json | undefined, at: string, most: number, read: (x: Json, at: string) => T): T[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > most) return malformed(at, `is a list of at most ${most}`);
  return v.map((x, i) => read(x, `${at} ${i + 1}`));
}
const line = (v: Json | undefined, at: string, most: number): string =>
  typeof v === 'string' && isLine(v, most) ? v : malformed(at, `is one line of 1 to ${most} characters`);
const text = (v: Json | undefined, at: string, most: number): string =>
  typeof v === 'string' && v.trim() !== '' && [...v].length <= most
    ? v
    : malformed(at, `is a text of 1 to ${most} characters`);
const slug = (v: Json | undefined, at: string): string =>
  typeof v === 'string' && isSlug(v) ? v : malformed(at, 'is no short name');
const integer = (v: Json | undefined, at: string, least: number, most: number): number =>
  typeof v === 'number' && Number.isInteger(v) && v >= least && v <= most
    ? v
    : malformed(at, 'is no such number');
const tool = (v: Json, at: string): string => (isToolName(v) ? v : malformed(at, 'is no name of a tool'));

function lookIn(v: Json | undefined): Blueprint['look'] {
  if (v === undefined) return {};
  const said = fields(v, 'look', [], ['shape', 'colour']);
  const named = (key: string): string => (said[key] === undefined ? '' : line(said[key], key, MAX_NAME));
  const [shape, colour] = [
    shapeIn(named('shape')),
    named('colour') === '' ? undefined : colourIn(named('colour')),
  ];
  return { ...(shape === undefined ? {} : { shape }), ...(colour === undefined ? {} : { colour }) };
}

const MODEL = /^[a-z0-9][a-z0-9-]{0,63}\/[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;
export const isModelName = (v: unknown): v is string => typeof v === 'string' && MODEL.test(v);

const skillName = (v: Json | undefined, at: string): string =>
  typeof v === 'string' && isSkillName(v) ? v : malformed(at, 'has no short name');
/** What stands in the lists of a task that travels: the fields that each entry has, and those that it may have. */
const TASK_PARTS: Readonly<Record<string, readonly [must: readonly string[], may?: readonly string[]]>> = {
  inputs: [['name', 'type', 'required']],
  sources: [['id', 'label', 'route'], ['origin']],
  steps: [['n', 'text', 'from'], ['source']],
  rules: [['id', 'words', 'from', 'check']],
};
const TASK = [
  ...['v', 'id', 'name', 'title', 'when', 'notFor', 'inputs', 'sources', 'steps', 'exact', 'rules'],
  ...['result', 'madeBy', 'taughtAt'],
];
/**
 * A task as `plainTask` makes one to travel, and no other. A task of this installation knows more fields, such as an account,
 * an item of the vault or a value that it assumes: `takenTask` would drop them, and here they refuse all of it.
 */
export function sharedTask(v: Json | undefined, name: string, at: string): JsonObject {
  const task = fields(v, at, TASK);
  for (const [part, [must, may]] of Object.entries(TASK_PARTS))
    list(task[part], `${at}, its ${part},`, MOST_PARTS, (x, where) => fields(x, where, must, may));
  fields(task['result'], `${at}, its result,`, ['form'], ['fields']);
  try {
    if (readTask(JSON.stringify(task)).name === name) return task;
  } catch (e) {
    // It names the field that is wrong, which are words of whoever sent it.
    if (!(e instanceof XinuError)) throw e;
  }
  return malformed(at, 'is no task that can be read');
}
function skillIn(v: Json, at: string): SharedSkill {
  const isTask = typeof v === 'object' && v !== null && !Array.isArray(v) && Object.hasOwn(v, 'task');
  if (isTask) {
    const s = fields(v, at, ['name', 'task']);
    const name = skillName(s['name'], at);
    return { name, task: sharedTask(s['task'], name, at) };
  }
  const s = fields(v, at, ['name', 'description', 'text']);
  return {
    name: skillName(s['name'], at),
    description: line(s['description'], `${at}, its description,`, 1000),
    text: text(s['text'], at, LIMITS.skill),
  };
}

const DAY = /^\d{4}-\d\d-\d\d$/;
function stepIn(v: Json, at: string): Step {
  const { n, of, from } = fields(v, at, ['n', 'of', 'from']);
  const unit = STEPS.find((x) => x === of);
  if (unit === undefined || typeof from !== 'string' || !DAY.test(from)) return malformed(at, 'is no step');
  return { n: integer(n, at, 2, 99), of: unit, from };
}
function routineIn(v: Json, at: string): SharedRoutine {
  const r = fields(v, at, ['slug', 'name', 'prompt', 'cron'], ['nth', 'step', 'tools']);
  const cron = line(r['cron'], `${at}, its time,`, 200);
  try {
    parseCron(cron);
  } catch {
    malformed(at, 'has no time that can be read');
  }
  const nth = list(r['nth'], `${at}, its days,`, 5, (x, where) => integer(x, where, -5, 31));
  if (nth.includes(0)) malformed(at, 'has a day 0');
  return {
    ...{ slug: slug(r['slug'], at), name: line(r['name'], at, LIMITS.routine), cron },
    prompt: text(r['prompt'], at, LIMITS.prompt),
    ...(nth.length === 0 ? {} : { nth }),
    ...(r['step'] === undefined ? {} : { step: stepIn(r['step'], at) }),
    tools: list(r['tools'], `${at}, its tools,`, LIMITS.tools, tool),
  };
}

const MUST = ['v', 'name', 'soul'];
const MAY = ['role', 'look', 'model', 'starters', 'tools', 'skills', 'routines'];

/**
 * Reads what came from anybody. All of it is as it has to be, or nothing of it is taken: whoever sends a field that is not
 * known here means something by it, and the owner would not hear of it. `foreign`: the tools that it asks for and that no
 * shared bot gets.
 */
export function readBlueprint(given: unknown): { bot: Blueprint; foreign: string[] } {
  const texts = textsIn(given);
  const v =
    typeof given === 'object' && given !== null && Object.hasOwn(given, 'v') ? (given as JsonObject)['v'] : 0;
  if (typeof v === 'number' && Number.isInteger(v) && v > VERSION)
    unfit('newer', 'this bot was shared by a newer version of Xinu Bot. Update to add it');
  const b = fields(given, 'it', MUST, MAY);
  if (b['v'] !== VERSION) malformed('it', 'has a version that does not exist');
  if (secretsIn(texts.join('\n\n')).length > 0)
    unfit('secret', 'this shared bot holds a password or a key, so it is not added. Ask for a new link');

  const asked = list(b['tools'], 'tools', LIMITS.tools, tool);
  const routines = list(b['routines'], 'routine', LIMITS.routines, routineIn);
  const all = new Set([
    ...asked.filter((t) => !mayAsk(t)),
    ...routines.flatMap((r) => r.tools.filter((t) => !mayUse(t))),
  ]);
  const skills = list(b['skills'], 'skill', LIMITS.skills, skillIn);
  for (const [what, names] of [
    ['skills', skills.map((s) => s.name)],
    ['routines', routines.map((r) => r.slug)],
  ] as const)
    if (new Set(names).size < names.length) malformed(what, 'have the same name twice');
  const { model } = b;
  if (model !== undefined && !isModelName(model)) malformed('model', 'is no name of a model');
  return {
    bot: {
      ...{ v: VERSION, name: line(b['name'], 'name', MAX_NAME), look: lookIn(b['look']) },
      role: b['role'] === undefined ? '' : line(b['role'], 'role', LIMITS.role),
      soul: text(b['soul'], 'what it is told', LIMITS.soul),
      ...(isModelName(model) ? { model } : {}),
      starters: list(b['starters'], 'starter', LIMITS.starters, (x, at) => line(x, at, LIMITS.starter)),
      tools: [...new Set(asked.filter(mayAsk))],
      skills,
      routines: routines.map((r) => ({ ...r, tools: [...new Set(r.tools.filter(mayUse))] })),
    },
    foreign: [...all],
  };
}

/** As it travels: short, and without what is empty. */
export function blueprintJson(b: Blueprint): JsonObject {
  const isThere = (v: unknown): boolean =>
    v !== undefined && v !== '' && !(typeof v === 'object' && v !== null && Object.keys(v).length === 0);
  const routines = b.routines.map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => isThere(v))));
  return Object.fromEntries(Object.entries({ ...b, routines }).filter(([, v]) => isThere(v)));
}
