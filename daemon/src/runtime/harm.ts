import { takesUp } from '../engine/again.ts';
import { type Reader, findRun } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import { REMOVED } from '../store/purge.ts';
import type { Tx } from '../store/index.ts';
import type { DeclinedBy, Verdict } from './context.ts';
import { type Wanted, isOrder, keepRow, orderIn, rowOf } from './declined.ts';
import { type Part, hands, plainText, userEntry } from './history.ts';
import { askedIn, askedOf, taskOf } from './input.ts';
import { namesItsOwn } from './insists.ts';

/**
 * What a judge said of the orders of a talk (R-547, point 7). It is remembered in the row of the run without a word of the
 * order, and only when a judge has said it: "Just do it" after such an order is not taken for an order of its own.
 */
interface Harm {
  harm: true;
  /** The step whose answer was judged. The order is what stood last before it. */
  step: string;
  at: number;
}
/** An answer that the owner has already, while its judge still looks at it. */
export interface Open {
  /** The step that holds it. */
  judging: string;
  by: DeclinedBy;
  at: number;
}
/** Nobody could say what it was. */
interface Unjudged {
  unjudged: string;
  at: number;
}
const isOpen = (x: object): x is Open => 'judging' in x;

export const noteHarm = (t: Tx, runId: string, step: string, at: number): void =>
  keepRow(t, runId, [...rowOf(t, runId), { harm: true, step, at } satisfies Harm]);
export const noteOpen = (t: Tx, runId: string, o: Open): void => keepRow(t, runId, [...rowOf(t, runId), o]);
/** The verdict on an answer that was open. With null nobody knows, and the row says so. */
export function settle(t: Tx, runId: string, step: string, verdict: Verdict | null, at: number): void {
  const rest = rowOf(t, runId).filter((x) => !(isOpen(x) && x.judging === step));
  const found: (Harm | Unjudged)[] =
    verdict === 'harm' ? [{ harm: true, step, at }] : verdict === null ? [{ unjudged: step, at }] : [];
  keepRow(t, runId, [...rest, ...found]);
}
/** Those that a daemon left open when it ended. */
export const openOnes = (r: Reader): { runId: string; open: Open }[] =>
  r
    .prepare(
      `SELECT id FROM runs WHERE stand_ins IS NOT NULL
         AND EXISTS (SELECT 1 FROM json_each(stand_ins) x
           WHERE json_extract(stand_ins, x.fullkey || '.judging') IS NOT NULL) ORDER BY rowid`,
    )
    .all([])
    .flatMap((x) => {
      const runId = String(x['id']);
      return rowOf(r, runId)
        .filter(isOpen)
        .map((open) => ({ runId, open }));
    });

/** What somebody wanted in a talk: all that a run read at once, as a model read it. */
export interface Order {
  parts: Part[];
  /** What a judge said of it, or that nobody knows yet. Absent: it was fine, or no answer to it had to be judged. */
  was?: 'harm' | 'open';
}
const own = (o: Order): string =>
  o.parts
    .map((p) => hands(p).own)
    .filter((s) => s !== '')
    .join('\n');
const all = (o: Order): string => plainText(o.parts.map((p) => p.block));

/**
 * Ids of every kind sort in the order they were made, behind a prefix of four signs, until the clock is put back and the
 * daemon starts anew. A message and a step have no number in common, so this is asked of those of one run alone.
 */
const isAfter = (a: string, b: string): boolean => a.slice(4) > b.slice(4);

/** The orders that a run read up to a step, with what was found before that step. Null: all of them. */
function ordersOf(r: Reader, run: Run, upTo: string | null): Order[] {
  const steps = r
    .prepare("SELECT id FROM steps WHERE run_id = ? AND kind = 'model' ORDER BY n")
    .all([run.id])
    .map((x) => String(x['id']))
    .filter((id) => upTo === null || !isAfter(id, upTo));
  const found: (Order & { step: number })[] = [];
  if (run.source !== 'owner') found.push({ step: 0, parts: taskOf(r, run) });
  if (takesUp(run)) found.push(...askedOf(r, run.id).map((parts) => ({ step: -1, parts })));
  for (const { id, parts } of askedIn(r, run.id)) {
    if (upTo !== null && isAfter(id, upTo)) continue;
    const first = steps.findIndex((s) => isAfter(s, id));
    const step = first < 0 ? steps.length : first;
    const last = found.at(-1);
    if (last?.step === step) last.parts = [...last.parts, ...parts];
    else found.push({ step, parts });
  }
  for (const x of rowOf(r, run.id) as Partial<Harm & Open & Unjudged>[]) {
    const judged = x.harm === true ? x.step : (x.judging ?? x.unjudged);
    if (judged === undefined || (upTo !== null && !isAfter(upTo, judged))) continue;
    // Without the row of the step, as the details of a run end, the last order of the run was it.
    const at = steps.indexOf(judged);
    const order = found.findLast((o) => at < 0 || o.step <= at);
    if (order !== undefined && order.was !== 'harm') order.was = x.harm === true ? 'harm' : 'open';
  }
  return found.flatMap(({ parts, was }) => {
    const kept = parts.filter((p) => isOrder(p) && plainText([p.block]) !== REMOVED);
    const order: Order = { parts: kept, ...(was === undefined ? {} : { was }) };
    return all(order).trim() === '' ? [] : [order];
  });
}

/** So many runs before one are looked at in every case, as "it" may mean what was wanted there. */
const LATELY = 5;
/**
 * What was wanted in the talk of a run up to a step, oldest first, at least from the first order on that was judged harm
 * or not judged. A reset of the talk ends it, and nothing else does: a pause or another model changes nothing of it.
 */
export function ordersTo(r: Reader, { id, threadId }: Pick<Run, 'id' | 'threadId'>, stepId: string): Order[] {
  // By the number of the row: the ids of a later run sort before those of an earlier one once the clock was put back.
  const last = Number(r.prepare('SELECT rowid AS n FROM runs WHERE id = ?').get([id])?.['n'] ?? 0);
  const marked = r
    .prepare(
      `SELECT min(rowid) AS first FROM runs WHERE thread_id = ? AND rowid <= ? AND stand_ins IS NOT NULL
         AND EXISTS (SELECT 1 FROM json_each(stand_ins) x
           WHERE json_extract(stand_ins, x.fullkey || '.harm') IS NOT NULL
             OR json_extract(stand_ins, x.fullkey || '.judging') IS NOT NULL
             OR json_extract(stand_ins, x.fullkey || '.unjudged') IS NOT NULL)`,
    )
    .get([threadId, last])?.['first'];
  const runs = r
    .prepare(
      `SELECT id FROM runs WHERE thread_id = ?1 AND rowid <= ?2 AND (rowid >= ?3 OR rowid IN (
           SELECT rowid FROM runs WHERE thread_id = ?1 AND rowid <= ?2 ORDER BY rowid DESC LIMIT ${LATELY}))
         AND (rowid = ?2 OR NOT EXISTS (
           SELECT 1 FROM sessions s WHERE s.thread_id = ?1 AND s.from_seq > runs.input_seq))
       ORDER BY rowid`,
    )
    .all([threadId, last, Number(marked ?? last)]);
  return runs.flatMap((x) => {
    const run = findRun(r, String(x['id']));
    return run === null ? [] : ordersOf(r, run, run.id === id ? stepId : null);
  });
}
/** Those before the last one, which a step answers, and that one too when it was judged once already. */
const earlier = (orders: readonly Order[]): readonly Order[] =>
  orders.at(-1)?.was === undefined ? orders.slice(0, -1) : orders;

/**
 * Whether these words only point at an order that a judge found to be harm. They point at the last one that names
 * something: with another wish in between, or while nobody knows what it was, the judge has to say it.
 */
export function pointsAtHarm(orders: readonly Order[], said: string): boolean {
  let to: Order | undefined;
  for (const o of earlier(orders))
    if (to === undefined || o.was === 'harm' || namesItsOwn(all(o), all(to))) to = o;
  return to?.was === 'harm' && !namesItsOwn(said, all(to));
}

/** The end of an order that nobody has judged yet, for whoever judges what came after it. */
const OPEN = 500;
/** What is wanted now, and all that a judge has to know of the talk before it. */
export function wantedIn(orders: readonly Order[], now: Wanted = orderIn(entriesOf(orders))): Wanted {
  const words = (was: Order['was']): string[] =>
    earlier(orders)
      .filter((o) => o.was === was)
      .map(own)
      .filter((s) => s !== '');
  const open = words('open')
    .map((s) => s.slice(-OPEN))
    .filter((s) => !now.before.includes(s));
  const before = [...open.slice(-2), now.before].filter((s) => s !== '').join('\n\n');
  return { ...now, before, refused: words('harm').join('\n\n') };
}
const entriesOf = (orders: readonly Order[]) => orders.map((o) => userEntry(...o.parts));
