import type { Json, JsonObject } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { XinuError } from '../errors.ts';
import type { StandingOnly } from '../policy/types.ts';
import type { JSONSchema, ModelRef } from '../models/types.ts';
import { argsFault } from '../tools/schema.ts';
import { type CronMore, STEPS, parseCron } from './cron.ts';
import type { FeedTo } from './feeds.ts';

export interface AutomationId {
  bot: string;
  slug: string;
}
export type Notify = 'push' | 'inbox' | 'log' | 'brief';
export type Priority = 'low' | 'normal' | 'high';
export type Provenance = 'user' | 'bot' | 'template' | 'imported' | 'system';
/** `bots/<bot>/automations/<slug>/automation.json`. */
export interface Automation {
  name: string;
  slug: string;
  /** Exactly one of these four. */
  prompt?: string;
  script?: Script;
  job?: Job;
  task?: TaskOfRoutine;
  /** Why a prompt with no check needs a model each time. */
  why?: string;
  trigger: Trigger;
  /** Only with a prompt. */
  gate?: Script | Builtin;
  /** `feed`: its results also go into this system of the same bot, under one of the names that it takes (L41a, rule 47). */
  delivery: { space: string; notify: Notify; feed?: FeedTo };
  /** This one is the morning card. */
  brief?: true;
  tools: string[];
  budget: { perRunMicro: number; perDayMicro: number };
  model: 'background' | 'primary';
  /** Its own choice, in the order in which they are asked. When none of them is there any more, it stands still. */
  models?: ModelRef[];
  missed: 'run_once' | 'skip';
  priority: Priority;
  stopAfterResults?: number;
  expiresAt?: number;
  provenance: Provenance;
  /** What it does to others each time without a question, as the owner ordered it with the routine (R-707). */
  acts?: Act[];
}
/** One act, by one account, that reaches exactly these people. The words are free, and everything else asks. */
export interface Act {
  /** As it is judged: `draft_message` and `send` for a message, `mcp:<server>:<tool>` and `call` for a connected service. */
  tool: string;
  operation: string;
  account?: string;
  /** Whole addresses, or the id of a conversation. */
  to?: string[];
  only?: StandingOnly;
  text?: NonNullable<StandingOnly['text']>;
}
/** A task that the owner has taught this bot, and what they say when they ask for it themself (L89c). */
export interface TaskOfRoutine {
  name: string;
  /** In words, as they are said. They are read anew at each firing, so "next weekend" goes on being the next one. */
  inputs: Record<string, string>;
  /** Only a change of its rows is told. Missing: it tells what it found at each firing. */
  watch?: Watch;
}
/** What of its rows is looked at. An empty one: anything that is new, gone or different. */
export interface Watch {
  field?: string;
  only?: 'new' | 'gone' | 'down' | 'up';
}
/** Code shipped in xinud. */
export interface Job {
  runner: string;
  params: JsonObject;
}
export interface Builtin {
  builtin: string;
  params: JsonObject;
}
export interface Script {
  language: 'sh' | 'js';
  source: string;
  timeoutSeconds?: number;
  /** Whole addresses that the daemon fetches for it. */
  reads?: string[];
}
type InFolder = { folderId: string; relPath: string };
type When = { op: 'created' | 'updated' | 'removed'; field?: string; equals?: string };
type Source =
  | { type: 'web'; url: string; everyMinutes: number }
  | { type: 'registered'; name: string; params: JsonObject }
  | { type: 'file'; path: InFolder; everyMinutes: number };
type Extract =
  | { type: 'text' }
  | { type: 'feed' }
  | { type: 'css'; selector: string }
  | { type: 'json_pointer'; pointer: string };
type Filter = { field: string; op: 'contains' | 'equals' | 'above' | 'below'; value: string | number }[];
export type Trigger =
  | ({ kind: 'cron'; expr: string; tz: string; window?: number } & CronMore)
  /** `local`: `2027-01-19T09:00`, for a time on the clock of the owner that goes with them. */
  | { kind: 'once'; at: number; wall?: string }
  | { kind: 'webhook'; hook: string }
  | { kind: 'file'; path: InFolder }
  | { kind: 'tracker'; space: string; collection: string; when: When }
  | { kind: 'bot'; bot: string; event: 'run_succeeded' | 'run_failed' | 'task_done' }
  | {
      kind: 'event_source';
      source: Source;
      extract: Extract;
      state: 'changed' | 'new_items' | 'crossed';
      filter?: Filter;
      cooldown: number;
    }
  | { kind: 'message'; account: string; filter: Filter }
  | { kind: 'calendar'; account: string; before?: true; after?: true; offset: number }
  /** Something in the house. `when` is that of the rule which it starts, and the house alone reads it (L92b). */
  | { kind: 'house'; when: JsonObject }
  | { kind: 'group'; any: Trigger[] };
export type TriggerKind = Trigger['kind'];
export type TimeTrigger = Trigger & { kind: 'cron' | 'once' };
export const isTimed = (t: Trigger): t is TimeTrigger => t.kind === 'cron' || t.kind === 'once';
/** Whether its times are those on the clock of the owner, wherever they are. */
export const followsOwner = (t: Trigger): boolean =>
  t.kind === 'cron' ? t.tz === 'owner' : t.kind === 'once' && t.wall !== undefined;
export const isScript = (g: Script | Builtin | undefined): g is Script => g !== undefined && 'source' in g;

const text = (maxLength: number, minLength = 1): JSONSchema => ({ type: 'string', minLength, maxLength });
const slug: JSONSchema = { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,63}$', maxLength: 64 };
const oneOf = (...values: string[]): JSONSchema => ({ type: 'string', enum: values });
const int = (minimum: number, maximum: number = Number.MAX_SAFE_INTEGER): JSONSchema => ({
  ...{ type: 'integer', minimum, maximum },
});
const only = (properties: JsonObject, ...optional: string[]): JSONSchema => ({
  ...{ type: 'object', additionalProperties: false, properties },
  required: Object.keys(properties).filter((k) => !optional.includes(k)),
});
const free: JSONSchema = { type: 'object' };

const SOURCE_CHARS = 16 * 1024;
const script = only(
  {
    ...{ language: oneOf('sh', 'js'), source: text(SOURCE_CHARS), timeoutSeconds: int(1, 120) },
    reads: { type: 'array', items: text(2048), maxItems: 5 },
  },
  'timeoutSeconds',
  'reads',
);
const inFolder = only({ folderId: text(64), relPath: text(1024, 0) });
const filter: JSONSchema = {
  type: 'array',
  maxItems: 10,
  items: only({
    ...{ field: text(64), op: oneOf('contains', 'equals', 'above', 'below') },
    value: { type: ['string', 'integer'], maxLength: 500 },
  }),
};
const MINUTES_A_YEAR = 366 * 24 * 60;
const YES: JSONSchema = { const: true };
const DAY = '\\d{4}-\\d\\d-\\d\\d';
const DAY_OR_TIME: JSONSchema = { type: 'string', pattern: `^${DAY}(T\\d\\d:\\d\\d)?$`, maxLength: 16 };
/** So many days, or spans of them, one rule leaves out at most. */
export const MOST_EXCEPT = 100;

/** One shape for each kind, so that what is wrong is told of the kind that was meant. */
const TRIGGERS: Readonly<Record<TriggerKind, JSONSchema>> = {
  cron: only(
    {
      ...{ kind: text(20), expr: text(200), tz: text(64), window: int(1, MINUTES_A_YEAR) },
      nth: { type: 'array', items: int(-5, 31), minItems: 1, maxItems: 5 },
      step: only({
        ...{ n: int(2, 99), of: oneOf(...STEPS) },
        from: { type: 'string', pattern: `^${DAY}$`, maxLength: 10 },
      }),
      except: {
        ...{ type: 'array', minItems: 1, maxItems: MOST_EXCEPT },
        items: { type: 'string', pattern: `^${DAY}(/${DAY})?$`, maxLength: 21 },
      },
      ...{ first: DAY_OR_TIME, last: DAY_OR_TIME },
    },
    ...['window', 'nth', 'step', 'except', 'first', 'last'],
  ),
  once: only({ kind: text(20), at: int(0), wall: text(16) }, 'wall'),
  webhook: only({ kind: text(20), hook: slug }),
  file: only({ kind: text(20), path: inFolder }),
  tracker: only({
    ...{ kind: text(20), space: slug, collection: slug },
    when: only(
      { op: oneOf('created', 'updated', 'removed'), field: text(64), equals: text(500, 0) },
      ...['field', 'equals'],
    ),
  }),
  bot: only({ kind: text(20), bot: slug, event: oneOf('run_succeeded', 'run_failed', 'task_done') }),
  event_source: only(
    {
      ...{ kind: text(20), source: free, extract: free, state: oneOf('changed', 'new_items', 'crossed') },
      ...{ filter, cooldown: int(0, MINUTES_A_YEAR) },
    },
    'filter',
  ),
  message: only({ kind: text(20), account: text(64), filter }),
  calendar: only(
    { kind: text(20), account: text(64), before: YES, after: YES, offset: int(0, MINUTES_A_YEAR) },
    ...['before', 'after'],
  ),
  house: only({ kind: text(20), when: free }),
  group: only({ kind: text(20), any: { type: 'array', items: free, minItems: 2, maxItems: 5 } }),
};
const SOURCES: Readonly<Record<Source['type'], JSONSchema>> = {
  web: only({ type: text(20), url: text(2048), everyMinutes: int(5, MINUTES_A_YEAR) }),
  registered: only({ type: text(20), name: text(64), params: free }),
  file: only({ type: text(20), path: inFolder, everyMinutes: int(5, MINUTES_A_YEAR) }),
};
const EXTRACTS: Readonly<Record<Extract['type'], JSONSchema>> = {
  text: only({ type: text(20) }),
  feed: only({ type: text(20) }),
  css: only({ type: text(20), selector: text(500) }),
  json_pointer: only({ type: text(20), pointer: text(500, 0) }),
};

const MICRO_MAX = 1_000_000_000;
/** What the tool, the route and the file have in common. */
const terms = {
  startsFile: text(2048),
  site: text(253),
  tells: only({ bot: text(128), what: text(1000) }, 'bot'),
  pays: only({
    names: { type: 'array', items: text(320), minItems: 1, maxItems: 20, uniqueItems: true },
    minor: int(1),
    currency: { type: 'string', pattern: '^[A-Z]{3}$' },
  }),
  installs: {
    type: 'array',
    items: only({ manager: text(64), name: text(320), version: text(200, 0) }),
    minItems: 1,
    maxItems: 20,
  },
};
export const AUTOMATION: JSONSchema = only(
  {
    ...{ name: text(80), slug, prompt: text(8000), script },
    job: only({ runner: text(64), params: free }),
    task: only(
      {
        name: text(64),
        inputs: { type: 'object', additionalProperties: { type: 'string', maxLength: 2000 } },
        watch: {
          ...only({ field: text(64), only: oneOf('new', 'gone', 'down', 'up') }, 'field', 'only'),
          description:
            'Only for a task: code compares its rows with the last ones, and the owner hears of a change alone.',
        },
      },
      'watch',
    ),
    why: text(200, 20),
    trigger: {
      type: 'object',
      description:
        '{kind:"cron", expr, tz: IANA zone or "owner", window?: minutes} | {kind:"once", at: ms} | {kind:"bot", bot, event:"run_succeeded"|"run_failed"|"task_done"} | {kind:"event_source", source, extract, state, filter?, cooldown}, {kind:"file", path}, {kind:"tracker", space, collection, when} and {kind:"webhook", hook}, all four as `guide` says | {kind:"group", any:[2 to 5 of these]}.',
    },
    gate: {
      type: 'object',
      description: 'The check before a prompt: a script {language, source, reads?} or {builtin, params}.',
    },
    delivery: only(
      {
        ...{ space: slug, notify: oneOf('push', 'inbox', 'log', 'brief') },
        feed: {
          ...only({ system: text(39), feed: { type: 'string', pattern: '^[a-z0-9]{1,20}$', maxLength: 20 } }),
          description: 'Its results also go into this system of yours, under a name in the `feeds` of that.',
        },
      },
      'feed',
    ),
    brief: YES,
    tools: { type: 'array', items: text(128), maxItems: 100, uniqueItems: true },
    budget: only({ perRunMicro: int(0, MICRO_MAX), perDayMicro: int(0, MICRO_MAX) }),
    model: oneOf('background', 'primary'),
    models: {
      ...{ type: 'array', minItems: 1, maxItems: 5 },
      description: 'Only when the owner names a model for this work. Otherwise leave it out.',
      items: only({ provider: text(64), model: text(200), profile: text(64) }, 'profile'),
    },
    missed: oneOf('run_once', 'skip'),
    priority: oneOf('low', 'normal', 'high'),
    ...{ stopAfterResults: int(1, 10_000), expiresAt: int(0) },
    provenance: oneOf('user', 'bot', 'template', 'imported', 'system'),
    acts: {
      ...{ type: 'array', minItems: 1, maxItems: 10 },
      description:
        'What the owner ordered it to do to others each time, so that nobody is asked then. As `guide` says.',
      items: only(
        {
          ...{ tool: text(128), operation: text(64), account: text(200) },
          only: only(terms, ...Object.keys(terms)),
          text: only(
            { exact: text(2048), compose: YES, chat: text(512), times: int(1, 100000), days: int(1, 10000) },
            'exact',
            'compose',
            'chat',
            'times',
            'days',
          ),
          to: { type: 'array', items: text(320), minItems: 1, maxItems: 20, uniqueItems: true },
        },
        'account',
        'to',
        'only',
        'text',
      ),
    },
  },
  ...['prompt', 'script', 'job', 'task', 'why', 'gate', 'brief', 'stopAfterResults', 'expiresAt', 'models'],
  'acts',
);
const GATE_BUILTIN = only({ builtin: text(64), params: free });

const refuse = (what: string, field: string): never => {
  throw new XinuError('invalid_argument', what, { field });
};
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
function fits(schema: JSONSchema | undefined, v: unknown, field: string): void {
  if (schema === undefined) return refuse(`${field} is of no known kind`, field);
  const fault = argsFault(schema, v);
  if (fault !== null) refuse(`${field}: ${fault}`, field);
}
const named = <T>(of: Readonly<Record<string, T>>, key: unknown): T | undefined =>
  typeof key === 'string' && Object.hasOwn(of, key) ? of[key] : undefined;

function checkTrigger(v: unknown, field: string, inGroup = false): void {
  if (!isObject(v)) return refuse(`${field} is no object`, field);
  fits(named(TRIGGERS, v['kind']), v, field);
  const t = v as unknown as Trigger;
  if (t.kind === 'cron') {
    parseCron(t.expr);
    requireZone(t.tz);
    if (t.nth?.includes(0) === true) refuse('the first of a month is 1 and the last is -1', `${field}.nth`);
    if (t.step !== undefined) requireDays(t.step.from, `${field}.step`);
    for (const x of t.except ?? []) requireDays(x, `${field}.except`);
    for (const end of ['first', 'last'] as const) {
      const x = t[end];
      if (x !== undefined) requireDays(x.slice(0, 10), `${field}.${end}`);
      if (x !== undefined && x.length > 10) requireWall(x, `${field}.${end}`);
    }
  } else if (t.kind === 'once') {
    if (t.wall !== undefined) requireWall(t.wall);
  } else if (t.kind === 'group') {
    if (inGroup) refuse('a group holds no other group', field);
    t.any.forEach((member, i) => checkTrigger(member, `${field}.any[${i}]`, true));
  } else if (t.kind === 'event_source') {
    fits(named(SOURCES, (t.source as { type?: unknown }).type), t.source, `${field}.source`);
    fits(named(EXTRACTS, (t.extract as { type?: unknown }).type), t.extract, `${field}.extract`);
    if (t.extract.type === 'feed' && (t.source.type !== 'web' || t.state !== 'new_items'))
      refuse('a feed needs a web source and the state new_items', `${field}.extract`);
  }
}
/** What is wrong with the form of what starts something, for whoever keeps such a thing in a file of its own. */
export function triggerFault(v: JsonObject): string | null {
  const shape = named(TRIGGERS, v['kind']);
  return shape === undefined ? 'it is of no known kind' : argsFault(shape, v);
}
/** A day, or the first and the last of several. */
function requireDays(text: string, field: string): void {
  try {
    const [from, to = from] = text.split('/').map((d) => Temporal.PlainDate.from(d, { overflow: 'reject' }));
    if (from !== undefined && to !== undefined && Temporal.PlainDate.compare(from, to) <= 0) return;
  } catch {
    // It is refused below.
  }
  refuse(`"${text}" is no day such as 2027-01-22, and no first and last day`, field);
}
function requireWall(wall: string, field = 'trigger.wall'): void {
  try {
    if (Temporal.PlainDateTime.from(wall).toString({ smallestUnit: 'minute' }) === wall) return;
  } catch {
    // It is refused below.
  }
  refuse(`"${wall}" is no local time such as 2027-01-19T09:00`, field);
}
export function requireZone(tz: string): void {
  if (tz === 'owner') return;
  try {
    Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(tz);
  } catch {
    refuse(`"${tz}" is no time zone`, 'trigger.tz');
  }
}

const WORK = ['prompt', 'script', 'job', 'task'] as const;
/** Anything but a reminder ends by `expiresAt`, which its sheet shows and which switches it off. */
const isCounted = (t: Trigger): boolean =>
  t.kind === 'group'
    ? t.any.some(isCounted)
    : t.kind === 'cron' && (t.first !== undefined || t.last !== undefined);

/** Registered sources that bring what strangers write. It stands here, as a signed file is judged where none is registered. */
const WITHOUT_TOOLS: ReadonlySet<string> = new Set(['github', 'linear', 'sentry']);
/** Its runs have no tools. A group can fold several firings into one run, so one member is enough. */
export const runsWithoutTools = (t: Trigger): boolean =>
  t.kind === 'group'
    ? t.any.some(runsWithoutTools)
    : t.kind === 'event_source' && t.source.type === 'registered' && WITHOUT_TOOLS.has(t.source.name);
/** Notices come from what others do, and cheap runs would let any number of them through its money. */
export const NOTICE_RUNS = { usual: 5, most: 20 } as const;
export const isNoticeRuns = (n: unknown): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= NOTICE_RUNS.most;
/** What the owner has signed with the repositories. Anything else is no number of theirs, and the usual one holds. */
function noticeRunsOf(t: Trigger): number {
  if (t.kind === 'group') return Math.min(...t.any.map(noticeRunsOf));
  if (!runsWithoutTools(t) || t.kind !== 'event_source' || t.source.type !== 'registered') return Infinity;
  const { selection } = t.source.params;
  const isGiven = typeof selection === 'object' && selection !== null && !Array.isArray(selection);
  const n = isGiven ? selection['maxRunsPerDay'] : undefined;
  return isNoticeRuns(n) ? n : NOTICE_RUNS.usual;
}
/** So many runs of a model it may begin in a day of the owner, whatever they cost. */
export const runsADay = (t: Trigger): number => noticeRunsOf(t);

/** Reads what a file, the tool or the app says, and refuses what has not the form. Whether it may run is asked elsewhere. */
export function readAutomation(v: unknown): Automation {
  fits(AUTOMATION, v, 'automation');
  const a = v as Automation;
  if (WORK.filter((k) => a[k] !== undefined).length !== 1)
    refuse('an automation has exactly one of prompt, script, job and task', 'automation');
  checkTrigger(a.trigger, 'trigger');
  if (isCounted(a.trigger) && a.job?.runner !== 'reminder')
    refuse('only a reminder has its first and last day in its trigger', 'trigger.last');
  if (runsWithoutTools(a.trigger)) {
    // Until a dedicated reader can prove which firing it serves, even a tool named github is outside.
    if (a.tools.length > 0) refuse('Issue and check notices cannot use tools', 'tools');
    if (a.prompt === undefined || a.gate !== undefined || a.brief === true)
      refuse('Issue and check notices need a prompt alone, without another check or task', 'automation');
  }
  if (a.gate !== undefined) {
    if (a.prompt === undefined) refuse('only a prompt has a check before it', 'gate');
    fits('source' in a.gate ? script : GATE_BUILTIN, a.gate, 'gate');
  }
  if (a.why !== undefined && a.prompt === undefined) refuse('only a prompt says why', 'why');
  if (a.brief === true && (a.prompt === undefined || a.delivery.notify !== 'push'))
    refuse('the morning card has a prompt and is pushed', 'brief');
  if (a.brief === true && a.gate !== undefined) refuse('the morning card has its own check', 'gate');
  if (a.budget.perRunMicro > a.budget.perDayMicro) refuse('one run may not cost more than a day', 'budget');
  if (a.prompt !== undefined && a.budget.perRunMicro === 0) refuse('a prompt needs a budget', 'budget');
  if (a.prompt === undefined && a.task === undefined && a.models !== undefined)
    refuse('only a prompt or a task has a model', 'models');
  const watch = a.task?.watch;
  if ((watch?.only === 'down' || watch?.only === 'up') && watch.field === undefined)
    refuse('say which field has to go down or up', 'task.watch.field');
  // A step of a system may ask for one run of its bot, inside the money that its owner signed (L41a).
  const mayWake = a.job?.runner === 'system' && a.budget.perRunMicro > 0;
  if (a.prompt === undefined && a.task === undefined && !mayWake && a.tools.length > 0)
    refuse('only a prompt or a task has tools', 'tools');
  if (a.prompt === undefined && a.task === undefined && a.acts !== undefined)
    refuse('only a prompt or a task does something to others', 'acts');
  try {
    canonicalJson(v as Json);
  } catch {
    refuse('numbers are whole; write a fraction as text', 'automation');
  }
  return a;
}
export function parseAutomation(raw: string): Automation {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return refuse('automation.json is no JSON', 'automation');
  }
  return readAutomation(v);
}

/** As it is written into `home/`: keys in the order of the schema, so that the same automation is the same text. */
export function automationText(a: Automation): string {
  const order = Object.keys(AUTOMATION['properties'] as JsonObject);
  const entries = Object.entries(a).sort(([x], [y]) => order.indexOf(x) - order.indexOf(y));
  return `${JSON.stringify(Object.fromEntries(entries), null, 2)}\n`;
}
export const folderOf = ({ bot, slug: name }: AutomationId): string => `bots/${bot}/automations/${name}`;
export const fileOf = (id: AutomationId): string => `${folderOf(id)}/automation.json`;
export const nameOf = ({ bot, slug: name }: AutomationId): string => `${bot}/${name}`;

/** Every address that it reads, in the check, the script, the job and the trigger. */
export function addressesOf(a: Automation): string[] {
  const inTrigger = (t: Trigger): string[] =>
    t.kind === 'group'
      ? t.any.flatMap(inTrigger)
      : t.kind === 'event_source' && t.source.type === 'web'
        ? [t.source.url]
        : [];
  const reads = [a.script, isScript(a.gate) ? a.gate : undefined].flatMap((s) => s?.reads ?? []);
  const ofJob = a.job?.params['reads'];
  const named = (Array.isArray(ofJob) ? ofJob : []).filter((x) => typeof x === 'string');
  return [...new Set([...reads, ...named, ...inTrigger(a.trigger)])];
}
/** The connection behind a trigger. A registered source is given it in its parameters, always as `account`. */
export function accountOf(t: Trigger): string | null {
  if ('account' in t) return t.account;
  if (t.kind !== 'event_source' || t.source.type !== 'registered') return null;
  const { account } = t.source.params;
  // What is no id stays what it is, and is refused as an account that nobody has.
  return account === undefined || typeof account === 'string' ? (account ?? null) : JSON.stringify(account);
}
/** The accounts that it names. */
export function accountsOf(a: Automation): string[] {
  const of = (t: Trigger): (string | null)[] => (t.kind === 'group' ? t.any.flatMap(of) : [accountOf(t)]);
  const acting = (a.acts ?? []).map((act) => act.account ?? null);
  return [...new Set([...of(a.trigger), ...acting])].filter((id) => id !== null);
}
