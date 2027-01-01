import type { Json, JsonObject } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../errors.ts';
import type { JSONSchema } from '../models/types.ts';
import { type Notify, type Priority, type Trigger, triggerFault } from '../scheduler/automation.ts';
import { argsFault } from '../tools/schema.ts';

/** What a system is, as `bots/<bot>/systems/<slug>/system.json` holds it. */
export interface System {
  name: string;
  slug: string;
  space: string;
  purpose: string;
  /** `packages`: `<name>@<exact version>` of npm. Every file of them stands in `packages.json`, which code writes. */
  runtime: { language: 'js'; packages?: string[] };
  steps: Step[];
  /** Whole addresses that the daemon reads before each step. */
  inputs: string[];
  /** Requests that a step works out itself. */
  uses?: Use[];
  /** Names into which a routine of the same bot may hand its results. */
  feeds?: string[];
  /** Trackers by their short names, and folders of the owner by their ids, both of its space. */
  reads?: { trackers?: string[]; folders?: string[] };
  writes?: { trackers?: string[] };
  book?: BookPlan;
  /** What it shows beside its reports: views that its steps write (L41b). */
  pages?: PagePlan[];
}
/** Where the key of a line goes. The step never sees it. */
export type KeyPlace = { header: string; prefix?: string } | { query: string };
/** One line of use: one site, one way of asking, and at most one key that is for this line alone. */
export interface Use {
  name: string;
  /** `https://api.example.com`, and nothing behind it. */
  origin: string;
  operation: { method: 'GET'; pathPrefix: string } | { method: 'POST'; path: string; kind: 'query' };
  /**
   * `label`: what the owner reads above the field in which they type the key. It is not called "secret", as the redactor
   * takes out whatever stands under such a name.
   */
  credential?: { label: string; place: KeyPlace };
}
/** One run of a model, only when the code of the step asks for it. */
export interface Judge {
  prompt: string;
  tools: string[];
  budget: { perRunMicro: number; perDayMicro: number };
}
export interface PagePlan {
  name: string;
  title: string;
  /** The step that draws it anew after a change of the version. Others may write it too. */
  step: string;
}
/** The button of a form on a page, by the id of its action there. */
export interface FormTrigger {
  kind: 'form';
  page: string;
  form: string;
}
/** Another step of the same system has ended well, or a routine has handed something over. */
export type JobTrigger = { kind: 'job'; step: string } | { kind: 'job'; feed: string };
/** A message that came into a connection, or a file that appeared in a folder of the owner. */
export type Start = Extract<Trigger, { kind: 'message' | 'file' }>;
export type Delivery = 'none' | 'inbox' | 'push' | 'brief';
export interface Step {
  name: string;
  /** `["node", "src/pull.mjs"]`, one after the other. */
  run: string[][];
  trigger: { kind: 'cron'; expr: string; tz: string } | { kind: 'manual' } | FormTrigger | JobTrigger | Start;
  expects?: Expects;
  timeoutSeconds?: number;
  memoryMb?: number;
  delivery: Delivery;
  priority?: Priority;
  /** When it reports, in one sentence for the owner. */
  tells?: string;
  judge?: Judge;
}
export interface Expects {
  maxAgeHours?: number;
  minRows?: number;
  minMarks?: number;
  /** Over the files of the result. */
  minBytes?: number;
}
/** A book on paper. Amounts are whole units of its currency. */
export interface BookPlan {
  currency: string;
  startCash: number;
  costBps: number;
  perOrder: number;
  perDay: number;
  loss: number;
  instruments: string[];
  against?: string;
}
/** The manifest with its code and its tests, by path. */
export interface Draft {
  system: System;
  files: Readonly<Record<string, string>>;
}

export const NOTIFY: Readonly<Record<Delivery, Notify>> = {
  ...{ none: 'log', inbox: 'inbox', push: 'push', brief: 'brief' },
};
const MOST_FILES = 40;
const FILE_CHARS = 64 * 1024;
const ALL_CHARS = 256 * 1024;
const FILE = /^(?:src|tests)\/[a-z0-9][a-z0-9_.-]{0,59}\.(?:mjs|json|csv|txt)$/;
const PROGRAM = /^src\/[a-z0-9][a-z0-9_.-]{0,59}\.mjs$/;
export const MANIFEST = 'system.json';
/** Which files of which packages a version stands on. Code writes it, and the digest of the version covers it. */
export const PACKAGES = 'packages.json';
/** More lines than this nobody reads on a sheet. */
const MOST_USES = 16;

const text = (maxLength: number, description?: string): JsonObject => ({
  ...{ type: 'string', minLength: 1, maxLength },
  ...(description === undefined ? {} : { description }),
});
const int = (minimum: number, maximum: number): JsonObject => ({ type: 'integer', minimum, maximum });
const only = (properties: JsonObject, ...optional: string[]): JsonObject => ({
  ...{ type: 'object', additionalProperties: false, properties },
  required: Object.keys(properties).filter((k) => !optional.includes(k)),
});
const MONEY = int(1, 1_000_000_000);
const NAME: JsonObject = { type: 'string', pattern: '^[a-z0-9]{1,20}$', maxLength: 20 };
const several = (items: JsonObject, maxItems: number): JsonObject => ({
  ...{ type: 'array', maxItems, uniqueItems: true, items },
});
const TRACKERS = several({ type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,63}$', maxLength: 64 }, 8);
const PATH: JsonObject = { type: 'string', pattern: '^/[^?#\\\\\\s]*$', maxLength: 500 };
const USE = only(
  {
    name: NAME,
    origin: text(300, 'https://api.example.com, with no path'),
    operation: {
      type: 'object',
      description: '{method:"GET", pathPrefix:"/v1/"} | {method:"POST", path:"/v1/search", kind:"query"}',
    },
    credential: only({
      label: text(
        40,
        'What the owner reads above the field for the key, as "Example key". Never the key itself',
      ),
      place: {
        type: 'object',
        description: '{header:"Authorization", prefix:"Bearer "} | {query:"api_key"}',
      },
    }),
  },
  'credential',
);
const OPERATIONS: Readonly<Record<string, JsonObject>> = {
  GET: only({ method: { const: 'GET' }, pathPrefix: PATH }),
  POST: only({ method: { const: 'POST' }, path: PATH, kind: { const: 'query' } }),
};
const INSTRUMENT: JsonObject = { type: 'string', pattern: '^[A-Z0-9][A-Z0-9.:-]{0,19}$', maxLength: 20 };
const STEP = only(
  {
    name: { type: 'string', pattern: '^[a-z0-9]{1,20}$', maxLength: 20 },
    run: {
      ...{ type: 'array', minItems: 1, maxItems: 6 },
      items: { type: 'array', minItems: 2, maxItems: 12, items: text(200) },
      description: 'Commands in their order, each ["node", "src/<file>.mjs", ...]',
    },
    trigger: {
      type: 'object',
      description:
        '{kind:"cron", expr, tz: IANA zone or "owner"} | {kind:"manual"} | {kind:"form", page, form: id of the action} | {kind:"job", step} | {kind:"job", feed} | {kind:"message", account, filter} | {kind:"file", path:{folderId, relPath}}',
    },
    expects: only(
      {
        ...{ maxAgeHours: int(1, 24 * 366), minRows: int(1, 500), minMarks: int(1, 50) },
        minBytes: int(1, 20 * 1024 * 1024),
      },
      ...['maxAgeHours', 'minRows', 'minMarks', 'minBytes'],
    ),
    ...{ timeoutSeconds: int(1, 120), memoryMb: int(64, 1024) },
    delivery: { type: 'string', enum: ['none', 'inbox', 'push', 'brief'] },
    priority: { type: 'string', enum: ['low', 'normal', 'high'] },
    tells: text(200, 'When it reports, in one sentence. Only for a step that is silent otherwise'),
    judge: only({
      prompt: text(4000, 'What the one run of a model does when the result has "wake"'),
      tools: several(text(128), 20),
      budget: only({ perRunMicro: MONEY, perDayMicro: MONEY }),
    }),
  },
  ...['expects', 'timeoutSeconds', 'memoryMb', 'priority', 'tells', 'judge'],
);
/** What the tool takes, and what a file has to be. */
export const SYSTEM: JSONSchema = only(
  {
    name: text(50),
    slug: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,38}$', maxLength: 39 },
    space: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,63}$', maxLength: 64 },
    purpose: text(200, 'What it is for, in one sentence'),
    runtime: only(
      {
        language: text(20, '"js"'),
        packages: several(text(230, 'Of npm, with its exact version: "simple-statistics@7.8.8"'), 20),
      },
      'packages',
    ),
    steps: { type: 'array', minItems: 1, maxItems: 12, items: STEP },
    inputs: { type: 'array', maxItems: 20, uniqueItems: true, items: text(2048) },
    uses: { type: 'array', maxItems: MOST_USES, items: USE },
    feeds: several(NAME, 4),
    reads: only({ trackers: TRACKERS, folders: several(text(64), 4) }, 'trackers', 'folders'),
    writes: only({ trackers: TRACKERS }, 'trackers'),
    book: only(
      {
        currency: { type: 'string', pattern: '^[A-Z]{3}$', maxLength: 3 },
        ...{ startCash: MONEY, costBps: int(1, 1000), perOrder: MONEY, perDay: MONEY, loss: MONEY },
        instruments: { type: 'array', minItems: 1, maxItems: 50, uniqueItems: true, items: INSTRUMENT },
        against: INSTRUMENT,
      },
      'against',
    ),
    pages: {
      ...{ type: 'array', minItems: 1, maxItems: 8 },
      items: only({
        name: { type: 'string', pattern: '^[a-z0-9]{1,20}$', maxLength: 20 },
        title: text(80),
        step: text(20, 'The step that draws it'),
      }),
    },
  },
  ...['uses', 'feeds', 'reads', 'writes', 'book', 'pages'],
);

const refuse = (what: string, field: string): never => {
  throw new XinuError('invalid_argument', what, { field });
};
export const notBuilt = (what: string, field: string): XinuError =>
  new XinuError('unsupported', `not built yet: ${what}`, { kind: 'not_built', field });
const isEmpty = (v: Json | undefined): boolean =>
  v === undefined || v === null || (typeof v === 'object' && Object.values(v).every((x) => isEmpty(x)));
const MAY_BE_EMPTY: ReadonlySet<string> = new Set(['uses', 'feeds', 'reads', 'writes', 'pages']);
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Said here and not by the schema of the tool, so that the bot hears why and what to write instead. */
function requireLanguage(runtime: Json | undefined): void {
  const language = isObject(runtime) ? runtime['language'] : undefined;
  if (language === 'python' || language === 'sh')
    throw notBuilt(
      'steps in another language than JavaScript, as their clock cannot be held still',
      'runtime',
    );
  if (typeof language === 'string' && language !== 'js') refuse('the language of a step is "js"', 'runtime');
}
/** Reads a manifest as a bot, a file or a row gives it. */
export function readSystem(v: unknown): System {
  if (!isObject(v)) return refuse('the manifest is no object', 'manifest');
  requireLanguage(v['runtime']);
  // What is empty asks for nothing, and is the same as nothing.
  const known = Object.fromEntries(
    Object.entries(v).filter(([k, x]) => !(MAY_BE_EMPTY.has(k) && isEmpty(x))),
  );
  const fault = argsFault(SYSTEM, known);
  if (fault !== null) refuse(`manifest: ${fault}`, 'manifest');
  const s = known as unknown as System;
  const names = s.steps.map((x) => x.name);
  if (new Set(names).size < names.length) refuse('two steps have the same name', 'steps.name');
  s.steps.forEach((x) => checkStep(x, s));
  s.inputs.forEach(checkAddress);
  checkUses(s);
  checkChain(s);
  for (const x of s.runtime.packages ?? [])
    if (packageOf(x) === null)
      refuse(`${x} is no name with its exact version, as "left-pad@1.3.0"`, 'runtime.packages');
  checkPages(s);
  const { book } = s;
  if (book?.against !== undefined && !book.instruments.includes(book.against))
    refuse('what the book is measured against is one of its instruments', 'book.against');
  return s;
}
function checkStep(x: Step, s: System): void {
  const { trigger } = x as { trigger: JsonObject };
  const keys = Object.keys(trigger).sort().join();
  if (trigger['kind'] === 'cron') {
    if (keys !== 'expr,kind,tz' || typeof trigger['expr'] !== 'string' || typeof trigger['tz'] !== 'string')
      refuse('a time is {kind:"cron", expr, tz}', 'steps.trigger');
  } else if (trigger['kind'] === 'form') {
    if (keys !== 'form,kind,page' || typeof trigger['page'] !== 'string' || !isActionId(trigger['form']))
      refuse('a form is {kind:"form", page, form: the id of its action on that page}', 'steps.trigger');
  } else if (trigger['kind'] === 'job') {
    if (!['kind,step', 'feed,kind'].includes(keys))
      refuse(
        'a job is {kind:"job", step: another step} or {kind:"job", feed: one of "feeds"}',
        'steps.trigger',
      );
    if ('feed' in trigger && !(s.feeds ?? []).some((f) => f === trigger['feed']))
      refuse(`"feeds" does not name ${JSON.stringify(trigger['feed'] ?? null)}`, 'steps.trigger');
  } else if (trigger['kind'] === 'message' || trigger['kind'] === 'file') {
    const fault = triggerFault(trigger);
    if (fault !== null) refuse(`what starts ${x.name}: ${fault}`, 'steps.trigger');
  } else if (trigger['kind'] !== 'manual')
    throw notBuilt(`starting a step by ${JSON.stringify(trigger['kind'] ?? null)}`, 'steps.trigger');
  else if (keys !== 'kind') refuse('a step by hand is {kind:"manual"}', 'steps.trigger');
  if (x.judge !== undefined && x.judge.budget.perRunMicro > x.judge.budget.perDayMicro)
    refuse('one run may not cost more than a day', 'steps.judge.budget');
  for (const [program, file = ''] of x.run)
    if (program !== 'node' || !PROGRAM.test(file))
      refuse('a command is ["node", "src/<file>.mjs", ...]', 'steps.run');
  // An empty answer of a site would pass for "nothing to tell" (rule 58).
  if (x.tells !== undefined && hearsOthers(s) && x.expects === undefined)
    refuse(
      `${x.name} is silent when nothing matters, so say in "expects" what a good answer has`,
      'steps.expects',
    );
}
export const isStart = (t: Step['trigger']): t is Start => t.kind === 'message' || t.kind === 'file';
/** Whether something that others wrote can stand in what its steps are given. */
export const hearsOthers = (s: Pick<System, 'inputs' | 'uses' | 'feeds' | 'steps'>): boolean =>
  s.inputs.length > 0 ||
  (s.uses ?? []).length > 0 ||
  (s.feeds ?? []).length > 0 ||
  s.steps.some((x) => isStart(x.trigger));

/** Headers that say how a request goes, and not who asks. */
const NOT_FOR_KEYS =
  /^(?:host|connection|content-.*|transfer-encoding|accept-encoding|cookie|te|upgrade|proxy-.*)$/i;
/** One long word with a digit in it. The label stands on the sheet, in the file and in the chat. */
const LOOKS_LIKE_A_KEY = /(?=\S*\d)\S{16,}/;
function checkUses({ uses = [] }: System): void {
  if (new Set(uses.map((u) => u.name)).size < uses.length)
    refuse('two lines of use have the same name', 'uses.name');
  for (const u of uses) {
    const { name, origin, credential } = u;
    if (URL.parse(origin)?.origin !== origin || !origin.startsWith('https://'))
      refuse(`${origin} is no origin such as https://api.example.com`, 'uses.origin');
    const operation = u.operation as unknown as JsonObject;
    const { method } = operation;
    const shape =
      typeof method === 'string' && Object.hasOwn(OPERATIONS, method) ? OPERATIONS[method] : undefined;
    const fault =
      shape === undefined ? 'a request is GET, or POST for a question' : argsFault(shape, operation);
    if (fault !== null) refuse(`${name}: ${fault}`, 'uses.operation');
    const path = u.operation.method === 'GET' ? u.operation.pathPrefix : u.operation.path;
    if (new URL(path, origin).pathname !== path)
      refuse(
        `${name}: write the path as the site reads it, without "." and ".." and with what is not plain encoded`,
        'uses.operation',
      );
    if (credential === undefined) continue;
    if (LOOKS_LIKE_A_KEY.test(credential.label))
      refuse(`${name}: "label" names the key and never holds it, as "Example key"`, 'uses.credential.label');
    checkPlace(name, credential.place);
  }
}
function checkPlace(name: string, place: KeyPlace): void {
  const keys = Object.keys(place).sort().join();
  const isHeader =
    'header' in place &&
    ['header', 'header,prefix'].includes(keys) &&
    /^[A-Za-z][A-Za-z0-9-]{0,39}$/.test(place.header) &&
    !NOT_FOR_KEYS.test(place.header) &&
    /^(?:[A-Za-z]{1,20} ?)?$/.test(place.prefix ?? '');
  const isQuery = 'query' in place && keys === 'query' && /^[\w.-]{1,40}$/.test(place.query);
  if ((!isHeader && !isQuery) || Object.values(place).some((x) => typeof x !== 'string'))
    refuse(`${name}: a key goes to {header, prefix?} or to {query}`, 'uses.credential.place');
}
/** A step that another one starts comes after it, so none starts itself by way of others. */
function checkChain({ steps }: System): void {
  const before = new Map(
    steps.flatMap(({ name, trigger: t }) =>
      t.kind === 'job' && 'step' in t ? [[name, t.step] as const] : [],
    ),
  );
  for (const [name, first] of before) {
    if (!steps.some((x) => x.name === first))
      refuse(`there is no step "${first}" to start ${name}`, 'steps.trigger');
    const seen = new Set([name]);
    for (let at: string | undefined = first; at !== undefined; at = before.get(at)) {
      if (seen.has(at)) refuse(`${name} would start itself again and again`, 'steps.trigger');
      seen.add(at);
    }
  }
}
/** `@scope/name@1.2.3`. Null: it is no such thing. */
export function packageOf(wish: string): { name: string; version: string } | null {
  const [, name, version] =
    /^((?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*)@(\d+\.\d+\.\d+(?:-[\w.-]+)?)$/.exec(wish) ?? [];
  return name === undefined || version === undefined ? null : { name, version };
}
const isActionId = (v: Json | undefined): boolean => typeof v === 'string' && /^[\w-]{1,40}$/.test(v);
function checkPages({ pages = [], steps }: System): void {
  const names = pages.map((p) => p.name);
  if (new Set(names).size < names.length) refuse('two pages have the same name', 'pages.name');
  for (const p of pages)
    if (!steps.some((x) => x.name === p.step)) refuse(`no step "${p.step}" draws ${p.name}`, 'pages.step');
  const forms = steps.flatMap(({ trigger: x }) => (x.kind === 'form' ? [`${x.page}/${x.form}`] : []));
  if (new Set(forms).size < forms.length) refuse('two steps start by the same form', 'steps.trigger');
  for (const { trigger: x } of steps)
    if (x.kind === 'form' && !names.includes(x.page)) refuse(`there is no page "${x.page}"`, 'steps.trigger');
}
function checkAddress(address: string): void {
  const url = URL.parse(address);
  if (
    url === null ||
    !['https:', 'http:'].includes(url.protocol) ||
    url.username !== '' ||
    url.password !== ''
  )
    refuse(`${address} is no whole address of a page`, 'inputs');
}

/** Checks the draft of a bot, or what lies on the disk. */
export function readDraft(manifest: unknown, files: unknown): Draft {
  const system = readSystem(manifest);
  if (!isObject(files)) return refuse('files are texts by their path', 'files');
  const all = Object.entries(files);
  if (all.length > MOST_FILES) refuse(`a system has at most ${MOST_FILES} files`, 'files');
  let chars = 0;
  for (const [path, body] of all) {
    if (!FILE.test(path) && path !== PACKAGES)
      refuse(`${path} is no file of a system: src/ and tests/ hold .mjs, .json, .csv and .txt`, 'files');
    if (typeof body !== 'string' || body.length > FILE_CHARS)
      return refuse(`${path} is longer than 64 KB`, 'files');
    chars += body.length;
  }
  if (chars > ALL_CHARS) refuse('its files are longer than 256 KB together', 'files');
  for (const { run } of system.steps)
    for (const [, file = ''] of run) if (!Object.hasOwn(files, file)) refuse(`there is no ${file}`, 'files');
  if ((system.runtime.packages ?? []).length > 0 !== Object.hasOwn(files, PACKAGES))
    refuse(`${PACKAGES} goes with "runtime.packages", and Xinu Bot writes it`, 'runtime.packages');
  return { system, files: Object.fromEntries(all.sort(([a], [b]) => (a < b ? -1 : 1))) as Draft['files'] };
}
/** Names a version: another manifest, another line of code or another test is another version. */
export const digestOf = ({ system, files }: Draft): string =>
  sha256Hex(
    canonicalJson({
      system: system as unknown as Json,
      files: Object.fromEntries(Object.entries(files).map(([path, body]) => [path, sha256Hex(body)])),
    }),
  );
export const testsOf = ({ files }: Draft): string[] =>
  Object.keys(files).filter((f) => /^tests\/.*\.test\.mjs$/.test(f));
export const folderOf = ({ bot, slug }: { bot: string; slug: string }): string =>
  `bots/${bot}/systems/${slug}`;
export const manifestText = (s: System): string => `${JSON.stringify(s, null, 2)}\n`;
/** The name of the automation of a step. A step has no hyphen, so it can be read in one way alone. */
export const automationSlug = (slug: string, step: string): string => `sys-${slug}-${step}`;
