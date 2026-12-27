import type { Json, JsonObject } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../errors.ts';
import type { JSONSchema } from '../models/types.ts';
import type { Notify, Priority } from '../scheduler/automation.ts';
import { argsFault } from '../tools/schema.ts';

/** What a system is, as `bots/<bot>/systems/<slug>/system.json` holds it. */
export interface System {
  name: string;
  slug: string;
  space: string;
  purpose: string;
  runtime: { language: 'js' };
  steps: Step[];
  /** Whole addresses that the daemon reads before each step. */
  inputs: string[];
  book?: BookPlan;
  /** What it shows beside its reports: views that its steps write (L41b). */
  pages?: PagePlan[];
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
export type Delivery = 'none' | 'inbox' | 'push' | 'brief';
export interface Step {
  name: string;
  /** `["node", "src/pull.mjs"]`, one after the other. */
  run: string[][];
  trigger: { kind: 'cron'; expr: string; tz: string } | { kind: 'manual' } | FormTrigger;
  expects?: Expects;
  timeoutSeconds?: number;
  memoryMb?: number;
  delivery: Delivery;
  priority?: Priority;
  /** When it reports, in one sentence for the owner. */
  tells?: string;
}
export interface Expects {
  maxAgeHours?: number;
  minRows?: number;
  minMarks?: number;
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
        '{kind:"cron", expr, tz: IANA zone or "owner"} | {kind:"manual"} | {kind:"form", page, form: id of the action}',
    },
    expects: only(
      { maxAgeHours: int(1, 24 * 366), minRows: int(1, 500), minMarks: int(1, 50) },
      ...['maxAgeHours', 'minRows', 'minMarks'],
    ),
    ...{ timeoutSeconds: int(1, 120), memoryMb: int(64, 1024) },
    delivery: { type: 'string', enum: ['none', 'inbox', 'push', 'brief'] },
    priority: { type: 'string', enum: ['low', 'normal', 'high'] },
    tells: text(200, 'When it reports, in one sentence. Only for a step that is silent otherwise'),
  },
  ...['expects', 'timeoutSeconds', 'memoryMb', 'priority', 'tells'],
);
/** What the tool takes, and what a file has to be. */
export const SYSTEM: JSONSchema = only(
  {
    name: text(50),
    slug: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,38}$', maxLength: 39 },
    space: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,63}$', maxLength: 64 },
    purpose: text(200, 'What it is for, in one sentence'),
    runtime: only({ language: { type: 'string', enum: ['js'] } }),
    steps: { type: 'array', minItems: 1, maxItems: 12, items: STEP },
    inputs: { type: 'array', maxItems: 20, uniqueItems: true, items: text(2048) },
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
  ...['book', 'pages'],
);

const refuse = (what: string, field: string): never => {
  throw new XinuError('invalid_argument', what, { field });
};
/** Parts of the plan that no build has yet. Each is refused by name: a field that nobody reads would be a promise. */
const LATER: Readonly<Record<string, string>> = {
  uses: 'requests that a step works out itself, and services with a key',
  feeds: 'files that another job hands over',
  reads: 'reading trackers and folders',
  writes: 'writing into trackers',
};
export const notBuilt = (what: string, field: string): XinuError =>
  new XinuError('unsupported', `not built yet: ${what}`, { kind: 'not_built', field });
const isEmpty = (v: Json | undefined): boolean =>
  v === undefined || v === null || (typeof v === 'object' && Object.values(v).every((x) => isEmpty(x)));
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Reads a manifest as a bot, a file or a row gives it. */
export function readSystem(v: unknown): System {
  if (!isObject(v)) return refuse('the manifest is no object', 'manifest');
  for (const [field, what] of Object.entries(LATER)) if (!isEmpty(v[field])) throw notBuilt(what, field);
  const { runtime } = v;
  if (isObject(runtime)) {
    if (runtime['language'] === 'python' || runtime['language'] === 'sh')
      throw notBuilt(
        'steps in another language than JavaScript, as their clock cannot be held still',
        'runtime',
      );
    if (runtime['packages'] !== undefined) throw notBuilt('packages', 'runtime.packages');
  }
  if (Array.isArray(v['steps']) && v['steps'].some((s) => isObject(s) && s['judge'] !== undefined))
    throw notBuilt('a step that asks a model', 'steps.judge');
  const known = Object.fromEntries(
    Object.entries(v).filter(([k, x]) => !(k in LATER) && !(k === 'pages' && isEmpty(x))),
  );
  const fault = argsFault(SYSTEM, known);
  if (fault !== null) refuse(`manifest: ${fault}`, 'manifest');
  const s = known as unknown as System;
  const names = s.steps.map((x) => x.name);
  if (new Set(names).size < names.length) refuse('two steps have the same name', 'steps.name');
  s.steps.forEach((x) => checkStep(x, s));
  s.inputs.forEach(checkAddress);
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
  } else if (trigger['kind'] !== 'manual')
    throw notBuilt('starting a step by a message, a file or another job', 'steps.trigger');
  else if (keys !== 'kind') refuse('a step by hand is {kind:"manual"}', 'steps.trigger');
  for (const [program, file = ''] of x.run)
    if (program !== 'node' || !PROGRAM.test(file))
      refuse('a command is ["node", "src/<file>.mjs", ...]', 'steps.run');
  // An empty answer of a site would pass for "nothing to tell" (rule 58).
  if (x.tells !== undefined && s.inputs.length > 0 && x.expects === undefined)
    refuse(
      `${x.name} is silent when nothing matters, so say in "expects" what a good answer has`,
      'steps.expects',
    );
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
    if (!FILE.test(path))
      refuse(`${path} is no file of a system: src/ and tests/ hold .mjs, .json, .csv and .txt`, 'files');
    if (typeof body !== 'string' || body.length > FILE_CHARS)
      return refuse(`${path} is longer than 64 KB`, 'files');
    chars += body.length;
  }
  if (chars > ALL_CHARS) refuse('its files are longer than 256 KB together', 'files');
  for (const { run } of system.steps)
    for (const [, file = ''] of run) if (!Object.hasOwn(files, file)) refuse(`there is no ${file}`, 'files');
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
export const hostsOf = (s: Pick<System, 'inputs'>): string[] => [
  ...new Set(s.inputs.map((x) => new URL(x).hostname)),
];
