import { XinuError } from '../../errors.ts';
import type { CellAt } from '../lookup/page.ts';
import { PARTS, type Part, WAYS, type Way } from '../lookup/planned.ts';

/**
 * One step of the way to the rows of a site (R-381). None of them signs in, submits, books, buys, sends, runs a script or
 * opens another origin, and none holds a value: `type` and `choose` name an input of the plan.
 */
export type LearnedStep =
  | { do: 'open'; path: string }
  | { do: 'find'; ref: string; role: string; label: string }
  | { do: 'type' | 'choose'; ref: string; input: string }
  | { do: 'press_search' | 'next_page'; ref: string }
  | { do: 'wait'; forRole: string; forLabel: string; seconds: number }
  | {
      do: 'read';
      /** What is compared: Flights, Cars. */
      into: string;
      rowRole: string;
      rowHas?: string;
      cells: Record<string, CellAt>;
    }
  | { do: 'expect'; role: string; label: string };
export interface LearnedSteps {
  v: 1;
  /** The very origin at which code has proved them, or the owner has shown them. They are good for no other one. */
  origin: string;
  version: number;
  /** When code alone has read the same rows with them as a model did. Empty: nobody has proved them. */
  provedAt: string;
  /** The owner has shown them (R-385): the way to the results, of which nobody knows yet what to read there. */
  shown?: true;
  steps: LearnedStep[];
}
type Read = Extract<LearnedStep, { do: 'read' }>;
export const isRead = (s: LearnedStep): s is Read => s.do === 'read';

const MOST_STEPS = 80;
const MOST_BYTES = 32 * 1024;
export const MOST_SECONDS = 20;

type Rule = (v: unknown) => boolean;
const text =
  (max: number, form?: RegExp): Rule =>
  (v) =>
    typeof v === 'string' && v !== '' && [...v].length <= max && (form === undefined || form.test(v));
const whole =
  (from: number, to: number): Rule =>
  (v) =>
    Number.isInteger(v) && Number(v) >= from && Number(v) <= to;
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const record =
  (must: Record<string, Rule>, maybe: Record<string, Rule> = {}): Rule =>
  (v) =>
    isRecord(v) &&
    Object.keys(v).every((k) => Object.hasOwn(must, k) || Object.hasOwn(maybe, k)) &&
    Object.entries(must).every(([k, fits]) => fits(v[k])) &&
    Object.entries(maybe).every(([k, fits]) => v[k] === undefined || fits(v[k]));

const ref = text(8, /^[a-z]\d+$/);
const role = text(30, /^[a-z]+$/);
/** The name that the page gives a control. */
const label: Rule = (v) => typeof v === 'string' && [...v].length <= 200;
/** Of this very site: "//other.example" is another one. */
const path = text(500, /^\/(?![/\\])[^\s\\]*$/);
const cell = record({}, { role: text(30), label: text(60), n: whole(1, 40) });
const CELL = /^[a-z][a-z ]{0,23}$/;
const cells: Rule = (v) =>
  isRecord(v) &&
  Object.keys(v).length <= 10 &&
  Object.entries(v).every(([name, at]) => CELL.test(name) && cell(at));
const STEPS: Readonly<Record<LearnedStep['do'], Rule>> = {
  open: record({ do: Boolean, path }),
  find: record({ do: Boolean, ref, role, label }),
  type: record({ do: Boolean, ref, input: text(100) }),
  choose: record({ do: Boolean, ref, input: text(100) }),
  press_search: record({ do: Boolean, ref }),
  next_page: record({ do: Boolean, ref }),
  wait: record({ do: Boolean, forRole: role, forLabel: label, seconds: whole(1, MOST_SECONDS) }),
  read: record({ do: Boolean, into: text(40), rowRole: text(30), cells }, { rowHas: text(80) }),
  expect: record({ do: Boolean, role, label }),
};
const step: Rule = (v) => {
  const of = isRecord(v) && typeof v['do'] === 'string' ? v['do'] : '';
  return Object.hasOwn(STEPS, of) && STEPS[of as LearnedStep['do']](v);
};
const FILE = record(
  {
    v: (v) => v === 1,
    origin: text(255, /^https?:\/\/[a-z0-9.-]+(?::\d+)?$/),
    version: whole(1, Number.MAX_SAFE_INTEGER),
    provedAt: (v) => v === '' || text(40, /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/)(v),
    steps: (v) => Array.isArray(v) && v.length > 0 && v.length <= MOST_STEPS && v.every(step),
  },
  { shown: (v) => v === true },
);
/** Whether there is an end to the way: rows to read, or the results of a search that the owner has shown. */
const leadsSomewhere = ({ steps, shown, provedAt }: LearnedSteps): boolean =>
  shown === true ? provedAt === '' && steps.some((s) => s.do === 'press_search') : steps.some(isRead);
/** Every act names a control that was found before it, so that nothing is pressed which no step has named. */
const namesItsControls = (steps: readonly LearnedStep[]): boolean => {
  const found = new Set<string>();
  return steps.every((s) => {
    if (s.do === 'find') found.add(s.ref);
    return s.do === 'find' || !('ref' in s) || found.has(s.ref);
  });
};

/** Reads a file of steps. It throws for whatever is no step of the closed list: these are data and never a script. */
export function readSteps(json: string): LearnedSteps {
  const wrong = (): never => {
    throw new XinuError('invalid_argument', 'this is no list of learned steps', { field: 'steps' });
  };
  if (Buffer.byteLength(json) > MOST_BYTES) return wrong();
  let found: unknown;
  try {
    found = JSON.parse(json);
  } catch {
    return wrong();
  }
  if (!FILE(found)) return wrong();
  const steps = found as LearnedSteps;
  return namesItsControls(steps.steps) && leadsSomewhere(steps) ? steps : wrong();
}
/** Whether code can keep these as a way to go again. */
export function areSteps(steps: LearnedStep[], more: Pick<LearnedSteps, 'shown'> = {}): boolean {
  const file: LearnedSteps = { v: 1, origin: 'https://a.example', version: 1, provedAt: '', ...more, steps };
  try {
    return readSteps(JSON.stringify(file)) !== null;
  } catch (e) {
    if (e instanceof XinuError) return false;
    throw e;
  }
}
/** Below the folder of a task. A port goes with a sign that a name of a file may have. */
export const fileOf = (host: string): string => `sites/${host.replaceAll(':', '_')}.json`;
/** The site of a file of steps, as its name says it. */
export const siteOfFile = (p: string): string => p.replace(/^.*\/([^/]+)\.json$/, '$1').replace('_', ':');
/** The file of the task in whose folder these steps are. */
export const taskFileBeside = (p: string): string => p.replace(/\/sites\/[^/]+$/, '/task.json');
/** Of a task of one bot, or of one that all bots have. */
export const isLearned = (p: string): boolean =>
  /^(?:bots\/[^/]+\/)?skills\/[^/]+\/sites\/[^/]+\.json$/.test(p);

/** Which part of which input a field takes, in one word: "dates.from.dmy". */
export const inputName = (u: { input: string; part?: Part; as?: Way }): string =>
  [u.input, u.part ?? '', u.as ?? ''].join('.').replace(/\.+$/, '');
export function inputOf(name: string): { input: string; part?: Part; as?: Way } | null {
  const [input = '', part = '', as = '', ...more] = name.split('.');
  const [isPart, isWay] = [PARTS.find((p) => p === part), WAYS.find((w) => w === as)];
  if (input === '' || more.length > 0) return null;
  if ((part !== '' && isPart === undefined) || (as !== '' && isWay === undefined)) return null;
  return {
    input,
    ...(isPart === undefined ? {} : { part: isPart }),
    ...(isWay === undefined ? {} : { as: isWay }),
  };
}
