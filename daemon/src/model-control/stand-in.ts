import type { RunContext } from '../engine/types.ts';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import type { ModelFacts } from '../models/facts.ts';
import type { ModelControl, ModelRef, Skipped } from '../models/types.ts';
import type { Clock } from '../ports.ts';
import { contextPolicy } from '../runtime/provider-check.ts';
import type { Store, Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { nameOf, reasonOf, sameRef, signInNames, speaksFor, timeWords } from './labels.ts';
import type { Role } from './types.ts';

export const STAND_IN = 'model_stand_in';
/** The same of work in the background. It has a code of its own, as neither says that the other was told. */
export const STAND_IN_BESIDE = 'model_stand_in_background';
const HOUR_MS = 60 * 60_000;

/** A model has answered in a run. */
export interface Answered {
  role: Role;
  ref: ModelRef;
  /** Any of these was meant to. */
  wanted: readonly ModelRef[];
  /** What was passed over before it, and why. */
  passed: readonly Skipped[];
}
/** An entry of `runs.stand_ins`: who worked in whose place, and why. */
export interface StandIn {
  role: Role;
  ref: ModelRef;
  /** The one that was chosen. */
  wanted: ModelRef;
  /** Missing when nobody knows. */
  why?: Pick<Skipped, 'why' | 'detail' | 'until'>;
  at: number;
  /** `false`: the next answer in this talk tells it. Missing: no talk does. */
  told?: boolean;
  /** It turned the order down itself, and the one in its place costs money each time, which the chosen one does not. */
  costs?: true;
}
interface Parts {
  clock: Clock;
  control: () => ModelControl | null;
  facts: () => Pick<ModelFacts, 'all'> | null;
  store: () => Pick<Store, 'readTx'>;
}

/**
 * For the owner when another model answers than the one they chose (R-126). In a talk it is one line: which, why, and
 * when theirs is back. It is said once, for as long as that one is out, and nothing is said when theirs answers again.
 * What was done in the background of a talk is told with its next answer. A run that nobody watches keeps it in its row, and
 * so does every run where the other one turned the order down: the owner asked for the work and not for who does it (R-699).
 * Only when that costs them money which their own model does not, the talk says so, once.
 */
export function noteStandIn(ctx: Pick<RunContext, 'run' | 'commit'>, o: Parts, a: Answered): void {
  const { run } = ctx;
  const stands = standInOf(o, run.space, a);
  const isDeclined = stands?.why?.why === 'declined';
  const isQuiet = stands?.why?.why === 'declined' && stands.costs !== true;
  const found = isQuiet ? null : stands;
  const isBeside = !run.attended || a.role === 'background';
  if (stands !== null && isDeclined && (isQuiet || !isBeside)) ctx.commit((t) => keep(t, run.id, stands));
  if (isBeside) {
    if (found !== null) ctx.commit((t) => keep(t, run.id, run.attended ? { ...found, told: false } : found));
    return;
  }
  const waiting = o.store().readTx((r) => waitingIn(r, run.threadId));
  if (found === null && waiting.length === 0) return;
  ctx.commit((t) => {
    if (found !== null) tell(t, o.clock, run, STAND_IN, found);
    for (const { runId, all } of waiting) {
      for (const s of all)
        // One line is enough when the same model is out for both.
        if (isWaiting(s) && (found === null || !speaksFor(found.wanted, s.wanted)))
          tell(t, o.clock, run, STAND_IN_BESIDE, s);
      put(
        t,
        runId,
        all.map((s) => (isWaiting(s) ? { ...s, told: true } : s)),
      );
    }
  });
}

/** Null: one that was meant to answer did. */
function standInOf(o: Parts, space: string, { role, ref, wanted, passed }: Answered): StandIn | null {
  const [first] = wanted;
  if (first === undefined || wanted.some((w) => speaksFor(w, ref))) return null;
  const told = passed.find((s) => speaksFor(first, s.ref));
  // What only broke off can have left a wait behind, and after a crash nobody remembers why.
  const seen =
    told !== undefined && told.why !== 'failed'
      ? told
      : (o
          .control()
          ?.choices([first], contextPolicy(NONE, space))
          .find((c) => c.skipped !== undefined)?.skipped ?? told);
  const { why, detail, until } = seen ?? {};
  return {
    ...{ role, ref, wanted: first, at: o.clock.now() },
    ...(why === undefined || detail === undefined
      ? {}
      : { why: { why, detail, ...(until === undefined ? {} : { until }) } }),
    ...(why === 'declined' && isPaidByUse(o, ref) && !isPaidByUse(o, first) ? { costs: true } : {}),
  };
}
/** Not on a plan, and not known to cost nothing. */
function isPaidByUse(o: Parts, ref: ModelRef): boolean {
  const control = o.control();
  if (control === null || control.runtimeOf(ref) !== null) return false;
  const price = o
    .facts()
    ?.all()
    .find((k) => speaksFor(ref, k.ref))?.price;
  return price === undefined || price === null || price.input > 0 || price.output > 0;
}

// -- In the row of the run

const isStandIn = (x: object): x is StandIn => 'wanted' in x;
const isWaiting = (s: object): s is StandIn => isStandIn(s) && s.told === false;
/** Beside them stand notes of the runtime on orders that were turned down, which nothing here tells or changes. */
const kept = (row: Record<string, unknown> | undefined): object[] =>
  typeof row?.['stand_ins'] === 'string' ? (JSON.parse(row['stand_ins']) as object[]) : [];
/** Who worked in whose place, without the other notes. */
export const standInsOf = (row: Record<string, unknown> | undefined): StandIn[] =>
  kept(row).filter(isStandIn);
const put = (t: Tx, runId: string, all: readonly object[]): void =>
  void t.prepare('UPDATE runs SET stand_ins = ? WHERE id = ?').run([JSON.stringify(all), runId]);
/** Once for each reason, however many steps the run has. */
function keep(t: Tx, runId: string, s: StandIn): void {
  const all = kept(t.prepare('SELECT stand_ins FROM runs WHERE id = ?').get([runId]));
  const isThere = all.some(
    (x) =>
      isStandIn(x) &&
      x.role === s.role &&
      sameRef(x.ref, s.ref) &&
      sameRef(x.wanted, s.wanted) &&
      x.why?.why === s.why?.why &&
      x.told === s.told,
  );
  if (!isThere) put(t, runId, [...all, s]);
}
const waitingIn = (r: Reader, threadId: string): { runId: string; all: object[] }[] =>
  r
    .prepare('SELECT id, stand_ins FROM runs WHERE thread_id = ? AND stand_ins IS NOT NULL ORDER BY rowid')
    .all([threadId])
    .map((row) => ({ runId: String(row['id']), all: kept(row) }))
    .filter(({ all }) => all.some(isWaiting));

// -- In the talk

function tell(
  t: Tx,
  clock: Clock,
  run: { id: string; threadId: string },
  code: typeof STAND_IN | typeof STAND_IN_BESIDE,
  { ref, wanted, why, costs }: StandIn,
): void {
  const names = signInNames(t);
  const now = clock.now();
  const did = code === STAND_IN ? 'answers here' : 'did the background work here';
  const begins = `${nameOf(ref, names, wanted)} ${did}, because `;
  const reason = `${nameOf(wanted, names, ref)} ${why === undefined ? 'did not answer' : reasonOf(why)}.`;
  const cost = costs === true ? ` ${nameOf(ref, names, wanted)} costs money each time it is used.` : '';
  const head = `${begins}${reason}${cost}`;
  const until = why?.until;
  const text =
    until === undefined || until <= now ? head : `${head} It is back ${timeWords(until, now, ownerZone(t))}.`;
  const isKnown =
    costs === true
      ? stoodHere(t, run.threadId, text)
      : isSaid(t, { code, run, first: wanted, begins, head, text, now });
  if (isKnown) return;
  putNotice(t, { code, text, threadId: run.threadId, runId: run.id });
}

/** Whether this very line was told in the talk, however long ago. */
const stoodHere = (t: Tx, threadId: string, text: string): boolean =>
  t
    .prepare(
      `SELECT 1 AS n FROM cards WHERE thread_id = ? AND kind = 'notice' AND json_extract(body, '$.text') = ? LIMIT 1`,
    )
    .get([threadId, text]) !== undefined;

function isSaid(
  t: Tx,
  a: {
    code: string;
    run: { id: string; threadId: string };
    first: ModelRef;
    begins: string;
    head: string;
    text: string;
    now: number;
  },
): boolean {
  const last = t
    .prepare(
      `SELECT run_id, created_at, json_extract(body, '$.text') AS text FROM cards
       WHERE thread_id = ? AND kind = 'notice' AND json_extract(body, '$.code') = ? ORDER BY rowid DESC LIMIT 1`,
    )
    .get([a.run.threadId, a.code]);
  if (last === undefined) return false;
  const [text, at] = [String(last['text']), Number(last['created_at'])];
  if (last['run_id'] === a.run.id) return text.startsWith(a.begins);
  // Another time is worth a line of its own, but not each time that a short wait begins again.
  if (!text.startsWith(a.head) || (text !== a.text && a.now - at > HOUR_MS)) return false;
  const answered = t
    .prepare(
      `SELECT 1 AS n FROM usage u JOIN runs r ON r.id = u.run_id
       WHERE r.thread_id = ? AND u.created_at > ? AND u.provider = ? AND u.model = ? AND u.output > 0
         AND (? IS NULL OR u.profile = ?) LIMIT 1`,
    )
    .get([
      a.run.threadId,
      at,
      a.first.provider,
      a.first.model,
      a.first.profile ?? null,
      a.first.profile ?? null,
    ]);
  return answered === undefined;
}
