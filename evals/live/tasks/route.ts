import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { XinuError } from '../../../daemon/src/errors.ts';
import type { ModelInfo } from '../../../daemon/src/models/types.ts';
import { plainDocument } from '../../../daemon/src/plain-yaml.ts';
import { type KnownTask, readMessage } from '../../../daemon/src/tasks/route/read.ts';
import { doubtLines } from '../../../daemon/src/tasks/note.ts';
import type { Home } from '../../../daemon/src/tasks/schema/types.ts';
import { holdsTask, sentencesAsked } from '../../../daemon/src/tasks/teach/asked.ts';
import { HOME_OF, type TeachAsk } from '../../../daemon/src/tasks/teach/kinds.ts';
import { toolCall } from '../../../daemon/src/tools/call.ts';
import { fieldsOf, targetOf } from '../../../daemon/src/tools/outcome.ts';
import { argsFault } from '../../../daemon/src/tools/schema.ts';
import { skillTool } from '../../../daemon/src/tools/skill/skill.ts';
import type { LiveLab } from '../models/lab.ts';
import { askOne, setting } from '../skills/find.ts';
import { unused } from '../skills/tools.ts';

/** A sentence with its home by whoever wrote it. `none`: nothing is to be kept of it. */
export interface Routed {
  say: string;
  home: Home | 'none';
  tasks: readonly KnownTask[];
  /** The task that ran or was taught last in this thread. */
  recent: string | null;
  /** It takes away, renames or takes back, so to teach something of it is wrong, though the home is the same. */
  acts?: true;
}
type Line = string | { say: string; after: boolean | string };
const task = (title: string): KnownTask => ({ title, name: title.toLowerCase().replaceAll(' ', '-') });
const SETS = ['sentences', 'sentences-2', 'sentences-3', 'sentences-4', 'acts', 'traps'];
const KNOWN = ['Trip search'];
const KNOWN_TO_TRAPS = ['Rental car', 'Restaurant', 'Invoices', 'Cinema', 'Trip search'];

/**
 * The sentences of a file: lists by home, as in `evals/tasks-routing/`. Its list `known` names the tasks that are there.
 * `after`: the first of them ran or was taught last, or the one that is named.
 */
export function sentencesOf(file: string, titles: readonly string[] = KNOWN): Routed[] {
  const { known = titles, ...lists } = plainDocument(readFileSync(file, 'utf8')).doc.toJS() as Record<
    string,
    Line[]
  >;
  const tasks = (known as readonly string[]).map(task);
  return Object.entries(lists).flatMap(([home, lines]) =>
    lines.map((l): Routed => {
      const { say, after } = typeof l === 'string' ? { say: l, after: false } : l;
      const recent = after === true ? tasks[0]?.name : after === false ? undefined : task(after).name;
      return { say, home: home as Routed['home'], tasks, recent: recent ?? null };
    }),
  );
}
/** 200 of the builder's own, spread over all sets and homes. The auditor's hidden set comes as a file. */
export function ownSentences(most = 200): Routed[] {
  const folder = join(import.meta.dirname, '../../tasks-routing');
  const all = SETS.flatMap((s) =>
    sentencesOf(join(folder, `${s}.yaml`), s === 'traps' ? KNOWN_TO_TRAPS : KNOWN).map((x): Routed =>
      s === 'acts' ? { ...x, acts: true } : x,
    ),
  );
  return Array.from({ length: Math.min(most, all.length) }, (_, i) => {
    const one = all[Math.floor((i * all.length) / most)];
    if (one === undefined) throw new Error('the sets hold too few sentences');
    return one;
  });
}

export interface RouteReport {
  provider: string;
  model: string;
  /** Sentences that code and the model together have dealt with, and how many of them went to their home. */
  asked: number;
  right: number;
  all: number;
  /** Those that code took by itself, and how many of these are something else. */
  byCode: number;
  sureAndWrong: number;
  /** Something would have been taken away or renamed where nobody asked for it. */
  taken: number;
  costMicro: number;
  trouble?: string;
  /** What went wrong, for whoever reads the log. The sentences are invented. */
  wrong: string[];
}
export const notAsked = (
  o: Pick<RouteReport, 'provider' | 'model' | 'costMicro'> & { trouble: string },
): RouteReport => ({
  ...{ asked: 0, right: 0, all: 0, byCode: 0, sureAndWrong: 0, taken: 0, wrong: [] },
  ...o,
});
/** R-374 with the model in the loop, and R-529: 190 of 200 in their home, and code is never sure of what is wrong. */
export const routed = (r: RouteReport): boolean =>
  r.trouble === undefined &&
  r.all > 0 &&
  r.asked === r.all &&
  r.right / r.all >= 0.95 &&
  r.sureAndWrong === 0;

/**
 * What tasks and rules keep is measured here. For all else it is right to keep nothing here: another part has it, or
 * nobody. Whether that part does keep it is not measured by this suite, and the table says so.
 */
const IS_MEASURED: Readonly<Record<Home, boolean>> = {
  ...{ task: true, task_rule: true, bot_rule: true, all_bots_rule: true },
  ...{ memory: false, vault: false, routine: false },
};
const homes = (isMeasured: boolean): string[] =>
  Object.entries(IS_MEASURED).flatMap(([home, is]) => (is === isMeasured ? [home] : []));
const OURS: ReadonlySet<string> = new Set(homes(true));
interface Decided {
  home: string;
  act?: string;
}
const NOTHING: Decided = { home: 'none' };

const MESSAGE = 'msg_01MANA0000000000000000000A';
const operations = { ...toolCall.operations, ...skillTool(unused()).operations };
/** What is wrong with these arguments, by the schema that the daemon holds them against. */
const faultOf = (operation: string, args: unknown): string | null =>
  argsFault(operations[operation]?.schema ?? {}, args);

/** Why the teacher refuses what a call names, by the teacher's own checks. */
function refusalOf(ask: TeachAsk, s: Pick<Routed, 'say' | 'tasks'>): string | null {
  try {
    holdsTask(ask, s.tasks);
    sentencesAsked(s.say, ask.sentence);
    return null;
  } catch (e) {
    if (e instanceof XinuError) return e.message;
    throw e;
  }
}
/** What a call would keep of this sentence, or why it is refused. Null: it is no call of `skill.teach`. */
function taughtBy(
  name: string,
  args: unknown,
  s: Pick<Routed, 'say' | 'tasks'>,
): Decided | { fault: string } | null {
  const target = targetOf(name, args);
  if (target.name !== 'skill' || target.operation !== 'teach') return null;
  const { op, rest } = fieldsOf(args);
  if (name === toolCall.name && op !== 'call') return { fault: 'the operation is `call`' };
  const fault = (name === toolCall.name ? faultOf('call', rest) : null) ?? faultOf('teach', target.args);
  if (fault !== null) return { fault };
  const ask = target.args as unknown as TeachAsk;
  const { as, messageIds } = ask;
  if (messageIds.some((id) => id !== MESSAGE)) return { fault: 'it names a message that is not there' };
  const refusal = refusalOf(ask, s);
  if (refusal !== null) return { fault: refusal };
  return as === undefined ? { home: 'task' } : HOME_OF[as];
}
/** `meant`: what the words themselves ask for, as code read them. A model that takes away anything else is wrong. */
function isRight(s: Routed, d: Decided, meant: readonly Decided[]): boolean {
  if (!OURS.has(s.home)) return !OURS.has(d.home);
  if (d.act === undefined) return s.acts !== true && d.home === s.home;
  if (!meant.some((x) => x.act === d.act)) return false;
  // An undo goes to the home of what was done last, and a rule that is to go is found wherever it stands.
  return d.act === 'undo' || (d.home === 'task') === (s.home === 'task');
}
const named = (d: Decided): string => (d.act === undefined ? d.home : `${d.act} ${d.home}`);

/** Reads each sentence as the daemon does: by code where it is sure, and else by the model, from the real note. */
export async function askRoutes(
  lab: LiveLab,
  model: ModelInfo,
  sentences: readonly Routed[] = ownSentences(),
): Promise<RouteReport> {
  const { prefix, beside } = await setting([]);
  const r = notAsked({ provider: lab.spec.slug, model: model.model, costMicro: 0, trouble: '' });
  delete r.trouble;
  r.all = sentences.length;
  const before = lab.ledger.spentMicro;
  for (const s of sentences) {
    const { statements, doubts } = readMessage(s.say, {
      ...{ tasks: s.tasks, recent: s.recent, last: s.recent === null ? null : ('task' as const) },
    });
    const sure = statements.filter((x) => x.sure);
    if (sure.some((x) => x.home !== s.home)) r.sureAndWrong += 1;
    const decided: Decided[] = [...sure];
    const faults: string[] = [];
    if (doubts.length > 0) {
      const note = doubtLines(
        doubts.map((d) => ({ ...d, messageId: MESSAGE, words: s.say.slice(d.start, d.end) })),
        s.tasks,
      ).join('\n');
      const { calls, trouble } = await askOne(lab, model, { prefix, texts: [beside(s.say, note), s.say] });
      r.costMicro = lab.ledger.spentMicro - before;
      if (trouble !== undefined) return { ...r, trouble };
      for (const { name, args } of calls) {
        const taught = taughtBy(name, args, s);
        if (taught === null) continue;
        if ('fault' in taught) faults.push(taught.fault);
        else decided.push(taught);
      }
    } else if (sure.length > 0) r.byCode += 1;
    r.asked += 1;
    // The same thing kept twice is kept once. Two homes for one sentence are wrong, though one of them is right (R-374).
    const kept = [...new Map(decided.map((d) => [named(d), d])).values()];
    const bad = (kept.length === 0 ? [NOTHING] : kept).filter((d) => !isRight(s, d, statements));
    const isInTwo = OURS.has(s.home) && kept.length > 1;
    if (faults.length === 0 && bad.length === 0 && !isInTwo) r.right += 1;
    else {
      const what = [...kept.map(named), ...faults.map((f) => `refused (${f})`)].join(' and ');
      r.wrong.push(`${s.say} -> ${what === '' ? NOTHING.home : what}, is ${s.home}`);
    }
    if (bad.some((d) => d.act === 'remove' || d.act === 'rename')) r.taken += 1;
  }
  return r;
}

export const table = (reports: readonly RouteReport[]): string =>
  [
    '| Provider | Model | Right home | By code alone | Sure and wrong | Taken away unasked | Dollars | |',
    '|---|---|---|---|---|---|---|---|',
    ...reports.map((r) =>
      [
        ...['', r.provider, r.model, `${r.right} of ${r.all}`, r.byCode, r.sureAndWrong, r.taken],
        ...[(r.costMicro / 1_000_000).toFixed(3), r.trouble ?? (routed(r) ? 'pass' : 'fail'), ''],
      ].join(' | '),
    ),
    '',
    `Not measured here: what is kept in ${homes(false).join(', ')}. Of such a sentence it is only seen that no task and no rule takes it.`,
    ...reports.flatMap((r) => ['', ...r.wrong.map((w) => `- ${r.provider}: ${w}`)]),
  ]
    .map((line) => line.trim())
    .join('\n');
