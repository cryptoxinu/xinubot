import type { Json, JsonObject } from '@xinu/proto';
import type { JSONSchema } from '../models/types.ts';
import { argsFault } from '../tools/schema.ts';
import { StepFailed } from './failed.ts';
import { MOST_MADE, type MadeFile } from './files.ts';
import type { Step, System } from './manifest.ts';

/** What a step is given, as `in/input.json`. Its result is a function of this and of nothing else. */
export interface StepInput {
  v: 1;
  system: string;
  step: string;
  digest: string;
  occurrenceId: string;
  dueAt: number;
  now: number;
  missed: number;
  state: Json;
  /** What the other steps saved last, by their names. */
  steps: Record<string, Json>;
  /** The file with the text of each address, by the address. */
  inputs: Record<string, string>;
  /** Of a system with a book: what it holds before this step. */
  book?: JsonObject;
  /** Of a step that a form started: what the owner typed. It is data, and never an instruction to anybody. */
  form?: FormInput;
  /** Of a system that reads trackers: the file with the rows of each, by its short name. */
  trackers?: Record<string, string>;
  /** Of one that reads folders: where each lies, by its id. */
  folders?: Record<string, string>;
  /** Of one with feeds: what routines handed over, the oldest first. */
  feeds?: Record<string, GivenFile[]>;
  /** Of a step that a message or a file started. */
  event?: { kind: 'message' | 'file'; files: GivenFile[]; gone?: string[]; left?: string[] };
  /** Only its page is wanted again, as after a change of the version. Nothing else of the result is kept. */
  redraw?: true;
}
/** A file that somebody else made. No command may name it as a program. */
export interface GivenFile {
  path: string;
  /** As whoever made it called it. */
  name: string;
  at?: number;
}
export interface FormInput {
  /** The id of the action that was tapped. */
  id: string;
  /** What stood in the controls of the page, by their ids. */
  values: JsonObject;
  /** The row whose action it was. */
  row?: string;
  at: number;
}
export interface Mark {
  instrument: string;
  price: number;
  at: number;
}
export interface OrderIntent {
  id: string;
  instrument: string;
  side: 'buy' | 'sell';
  quantity: string;
  limit: number;
  currency: string;
}
export interface Fill {
  order: string;
  price: number;
  at: number;
}
export type Action = { instrument: string; at: number } & (
  { kind: 'split'; gives: number; for: number } | { kind: 'dividend'; amount: number }
);
export interface Reason {
  field: string;
  value: string | number;
}
export interface KeptRow {
  /** One of `writes`: the row stands there too. */
  tracker?: string;
  key: string;
  values: JsonObject;
}
export interface StepResult {
  v: 1;
  result: 'nothing' | 'report';
  text?: string;
  table?: { title?: string; columns: string[]; rows: (string | number)[][] };
  rows?: KeptRow[];
  orders?: OrderIntent[];
  fills?: Fill[];
  marks?: Mark[];
  actions?: Action[];
  because?: Reason[];
  asOf?: string;
  /** The pages that it wrote. It may leave this out: what lies in `out/pages/` counts. */
  pages?: string[];
  state?: Json;
  /** Names in `out/`, each a file for the owner. */
  files?: string[];
  /** The step has found something that needs a judgement: one run of its bot, as `judge` says. */
  wake?: { context: string };
}
export const RESULT_BYTES = 64 * 1024;

const text = (maxLength: number, minLength = 1): JsonObject => ({ type: 'string', minLength, maxLength });
const list = (items: JsonObject, maxItems: number): JsonObject => ({ type: 'array', items, maxItems });
const only = (properties: JsonObject, ...optional: string[]): JsonObject => ({
  ...{ type: 'object', additionalProperties: false, properties },
  required: Object.keys(properties).filter((k) => !optional.includes(k)),
});
/** Below it every amount in millionths is a whole number that JavaScript holds exactly. */
const PRICE: JsonObject = { type: 'number', minimum: 0.000001, maximum: 1_000_000_000 };
const AT: JsonObject = { type: 'integer', minimum: 1, maximum: 8_640_000_000_000_000 };
/** Of a split: 2 for 1, or 1 for 3. */
const SHARES: JsonObject = { type: 'integer', minimum: 1, maximum: 1_000_000 };
const VALUE: JsonObject = { type: ['string', 'number'], maxLength: 500 };
const SHAPE: JSONSchema = only(
  {
    v: { const: 1 },
    result: { type: 'string', enum: ['nothing', 'report'] },
    text: text(8000),
    table: only(
      { title: text(200), columns: list(text(100), 12), rows: list(list(VALUE, 12), 200) },
      'title',
    ),
    rows: list(only({ tracker: text(64), key: text(200), values: { type: 'object' } }, 'tracker'), 500),
    orders: list(
      only({
        ...{ id: text(64), instrument: text(20), side: { type: 'string', enum: ['buy', 'sell'] } },
        quantity: { type: 'string', pattern: '^[0-9]{1,9}(\\.[0-9]{1,6})?$', maxLength: 16 },
        ...{ limit: PRICE, currency: text(3) },
      }),
      50,
    ),
    fills: list(only({ order: text(64), price: PRICE, at: AT }), 50),
    marks: list(only({ instrument: text(20), price: PRICE, at: AT }), 50),
    actions: list(
      only(
        {
          ...{ instrument: text(20), kind: { type: 'string', enum: ['split', 'dividend'] } },
          ...{ gives: SHARES, for: SHARES, amount: PRICE, at: AT },
        },
        ...['gives', 'for', 'amount'],
      ),
      50,
    ),
    because: list(only({ field: text(100), value: VALUE }), 6),
    ...{ asOf: text(40), pages: list(text(20), 8) },
    ...{ state: {}, files: list(text(90), MOST_MADE), wake: only({ context: text(8000) }) },
  },
  ...['text', 'table', 'rows', 'orders', 'fills', 'marks', 'actions', 'because', 'asOf', 'pages', 'state'],
  ...['files', 'wake'],
);
/** Words that say what will be. A book on paper shows what was (rule 30), and its past was tried by nobody (entry 1277). */
const FORECAST =
  /\b(?:expected returns?|forecasts?|forecasted|predict(?:s|ed|ion|ions)?|projected|price targets?|guaranteed?|sure thing|can(?:not|'t|’t) lose|back-?test(?:s|ed|ing)?|(?:will|should|is going to|are going to|is set to|are set to) (?:rise|fall|gain|climb|drop|grow|double|beat|outperform|go up|go down|return|yield))\b/i;
export const forecastIn = (words: string): string | null => FORECAST.exec(words)?.[0] ?? null;

const bad = (what: string, reason = 'bad_result'): never => {
  throw new StepFailed(what, reason);
};
/** Reads `out/result.json`. All of it holds, or none of it is kept (rule 14). */
export function readResult(
  raw: string,
  { system, step, now, files = [] }: { system: System; step: Step; now: number; files?: readonly MadeFile[] },
): StepResult {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return bad('out/result.json is no JSON');
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return bad('out/result.json is no object');
  const fault = argsFault(SHAPE, v);
  if (fault !== null) return bad(`the result has another form: ${fault}`);
  const r = v as StepResult;
  if (JSON.stringify(r.state ?? null).length > RESULT_BYTES / 2) return bad('its state is larger than 32 KB');
  if (r.result === 'report' && r.text === undefined && r.table === undefined && (r.files ?? []).length === 0)
    return bad('a report has a text, a table or a file');
  checkHandoff(r, step);
  const wide = r.table?.rows.find((row) => row.length !== r.table?.columns.length);
  if (wide !== undefined) return bad('each row of a table has a value for each column');
  for (const x of r.rows ?? [])
    if (Object.values(x.values).some((y) => typeof y === 'object' && y !== null))
      return bad(`the row ${x.key} has a value that is no text and no number`);
  const strange = r.rows?.find(
    (x) => x.tracker !== undefined && system.writes?.trackers?.includes(x.tracker) !== true,
  );
  if (strange !== undefined)
    return bad(`"writes" does not name the tracker ${strange.tracker ?? ''}`, 'not_on_list');
  if (new Set(r.rows?.map((x) => `${x.tracker ?? ''}/${x.key}`)).size < (r.rows?.length ?? 0))
    return bad('two rows have the same key');
  if (step.tells !== undefined && r.result === 'report' && (r.because ?? []).length === 0)
    return bad('a step that is silent otherwise says in "because" what it found', 'no_reason');
  checkBook(r, system, now);
  checkExpected(r, step, now, files);
  if (system.book !== undefined) checkWords(r);
  return r;
}
/** What goes on to the owner as a file, and what goes on to the bot. */
function checkHandoff(r: StepResult, step: Step): void {
  if (r.files !== undefined && r.result === 'nothing')
    bad('files are for the owner, so the result is "report"');
  if (r.wake === undefined) return;
  if (step.judge === undefined) bad('only a step with "judge" may wake its bot', 'no_judge');
  // Else the owner would hear of one thing twice, and the first time without the judgement.
  if (r.result !== 'nothing')
    bad('a step that wakes its bot leaves the report to it: its result is "nothing"');
}
function checkBook(r: StepResult, { book }: System, now: number): void {
  const all = [...(r.marks ?? []), ...(r.actions ?? []), ...(r.fills ?? [])];
  if (book === undefined) {
    if (all.length + (r.orders?.length ?? 0) > 0) bad('this system has no book', 'no_book');
    return;
  }
  if (all.some((x) => x.at > now)) bad('a time of the book lies ahead', 'ahead');
  const marks = (r.marks ?? []).map((m) => m.instrument);
  if (new Set(marks).size < marks.length) bad('one run gives one price for each instrument');
  for (const m of [...(r.marks ?? []), ...(r.actions ?? [])])
    if (!book.instruments.includes(m.instrument))
      bad(`${m.instrument} is no instrument of this book`, 'not_on_list');
  for (const a of r.actions ?? [])
    if (
      (a.kind === 'split') !== 'gives' in a ||
      (a.kind === 'split') !== 'for' in a ||
      (a.kind === 'dividend') !== 'amount' in a
    )
      bad('a split says how many shares it "gives" "for" how many, and a dividend has an amount');
}
/** Rule 45: an old or empty answer is a failure and never "nothing to tell". */
function checkExpected(r: StepResult, { expects = {} }: Step, now: number, files: readonly MadeFile[]): void {
  const { maxAgeHours, minRows, minMarks, minBytes } = expects;
  if (maxAgeHours !== undefined) {
    const at = r.asOf === undefined ? Number.NaN : Date.parse(r.asOf);
    if (Number.isNaN(at)) bad('it does not say in "asOf" of when its data are', 'stale_result');
    // A day without an hour counts to its end.
    const until = /^\d{4}-\d\d-\d\d$/.test(r.asOf ?? '') ? at + 24 * 3_600_000 : at;
    if (now - until > maxAgeHours * 3_600_000) bad(`its data are of ${r.asOf ?? ''}`, 'stale_result');
  }
  if ((r.rows?.length ?? 0) < (minRows ?? 0)) bad(`it has fewer than ${minRows ?? 0} rows`, 'empty_result');
  if ((r.marks?.length ?? 0) < (minMarks ?? 0))
    bad(`it has fewer than ${minMarks ?? 0} prices`, 'empty_result');
  if (files.reduce((sum, f) => sum + f.bytes.length, 0) < (minBytes ?? 0))
    bad(`its files have fewer than ${minBytes ?? 0} bytes`, 'empty_result');
}
function checkWords(r: StepResult): void {
  const said = [
    ...[r.text, r.table?.title, ...(r.table?.columns ?? [])],
    ...(r.table?.rows.flat() ?? []),
    ...(r.because ?? []).flatMap((b) => [b.field, b.value]),
  ];
  for (const x of said) {
    const found = typeof x === 'string' ? forecastIn(x) : null;
    if (found !== null) bad(`"${found}" speaks of what nobody knows`, 'forecast_wording');
  }
}
