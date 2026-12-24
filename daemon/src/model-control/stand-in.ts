import type { RunContext } from '../engine/types.ts';
import { putNotice } from '../engine/health.ts';
import { ownerZone } from '../engine/zone.ts';
import type { ModelControl, ModelRef, Skipped } from '../models/types.ts';
import type { Clock } from '../ports.ts';
import { contextPolicy } from '../runtime/provider-check.ts';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { nameOf, reasonOf, signInNames, speaksFor, timeWords } from './labels.ts';

export const STAND_IN = 'model_stand_in';
const HOUR_MS = 60 * 60_000;

/** A model has answered in a talk. */
export interface Answered {
  ref: ModelRef;
  /** Any of these was meant to. */
  wanted: readonly ModelRef[];
  /** What was passed over before it, and why. */
  passed: readonly Skipped[];
}

/**
 * One line for the owner when another model answers than the one they chose (R-126): which, why, and when theirs is
 * back. It is said once, for as long as that one is out, and nothing is said when theirs answers again.
 */
export function noteStandIn(
  ctx: Pick<RunContext, 'run' | 'commit'>,
  o: { clock: Clock; control: () => ModelControl | null },
  { ref, wanted, passed }: Answered,
): void {
  const [first] = wanted;
  if (first === undefined || wanted.some((w) => speaksFor(w, ref))) return;
  const { run } = ctx;
  const told = passed.find((s) => speaksFor(first, s.ref));
  // What only broke off can have left a wait behind, and after a crash nobody remembers why.
  const why =
    told !== undefined && told.why !== 'failed'
      ? told
      : (o
          .control()
          ?.choices([first], contextPolicy(NONE, run.space))
          .find((c) => c.skipped !== undefined)?.skipped ?? told);
  ctx.commit((t) => {
    const names = signInNames(t);
    const now = o.clock.now();
    const begins = `${nameOf(ref, names, first)} answers here, because `;
    const head = `${begins}${nameOf(first, names, ref)} ${why === undefined ? 'did not answer' : reasonOf(why)}.`;
    const until = why?.until;
    const text =
      until === undefined || until <= now
        ? head
        : `${head} It is back ${timeWords(until, now, ownerZone(t))}.`;
    if (isSaid(t, { run, first, begins, head, text, now })) return;
    putNotice(t, { code: STAND_IN, text, threadId: run.threadId, runId: run.id });
  });
}

function isSaid(
  t: Tx,
  a: {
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
       WHERE thread_id = ? AND kind = 'notice' AND json_extract(body, '$.code') = ? ORDER BY id DESC LIMIT 1`,
    )
    .get([a.run.threadId, STAND_IN]);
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
