import type { RunState } from '@xinu/proto';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { REMOVED } from '../store/purge.ts';
import type { Engine } from './engine.ts';
import { findRun, isActive, type Reader } from './rows.ts';
import { queueNext } from './run-end.ts';
import type { Run, TakenUp } from './types.ts';

/**
 * The reason of a run that ended because each model that was asked turned the order down (R-547). One that succeeded has it
 * when that was found out after the owner had the answer.
 */
export const DECLINED = 'declined';
/** The reason of a run whose connection to the model broke after the request had left; also the code of the notice. */
export const BROKE = 'connection_broke';
/** The reason of a run whose model got the request and did not answer in time. It has the same notice. */
export const SILENT = 'model_silent';
const LOST = {
  [BROKE]: 'The connection to the model broke before the answer was complete, so this is not finished.',
  [SILENT]: 'The model did not answer in time, so this is not finished.',
};
export const isLost = (reason: unknown): reason is keyof typeof LOST => reason === BROKE || reason === SILENT;
/** What the owner reads of such a run. */
export const lostText = (reason: unknown): string => LOST[isLost(reason) ? reason : BROKE];
const MAY_BE_TAKEN_UP: ReadonlySet<string | undefined> = new Set([DECLINED, BROKE, SILENT]);
/** Why the order was not sent again. */
export const NOT_SENT: Readonly<Record<Extract<TakenUp, { not: string }>['not'], string>> = {
  gone_on: ' Your order was not sent again, because the talk has gone on since.',
  unknown: ' Your order was not sent again, because it is not clear whether a step of it took effect.',
  routine: ' The order was not sent again, because it came from a routine and not from you.',
  not_owners: ' The order was not sent again, because it did not come from you.',
};

/**
 * A run that takes up the order of an earlier one. It has no run above it and stands under the root of that one, where
 * the order is: so its sends are for the same message, and a purge or the end of the detail finds both.
 */
export const takesUp = (run: Pick<Run, 'id' | 'rootId' | 'parentId'>): boolean =>
  run.parentId === undefined && run.rootId !== run.id;

/** In SQL: the run whose messages say what this one was asked. `run` is an expression for its id. */
export const orderRun = (run: string): string =>
  `(SELECT iif(parent_id IS NULL, root_id, id) FROM runs WHERE id = ${run})`;
/** In SQL: the run that read an order and all that took it up again. `run` is an expression for the id of the first. */
export const runsOfOrder = (run: string): string =>
  `(SELECT id FROM runs WHERE id = ${run} OR (root_id = ${run} AND parent_id IS NULL))`;

/** The owner wants an order done that got no answer. It is queued once more, without a second message. */
export function takeUp(e: Engine, t: Tx, runId: string): TakenUp {
  const run = findRun(t, runId);
  if (run === null || !MAY_BE_TAKEN_UP.has(run.stateReason)) return { not: 'gone_on' };
  return goOn(e, t, runId);
}

/** The owner wants more done of an order whose run is over, however it ended: by a button at its end. */
export function goOn(e: Engine, t: Tx, runId: string): TakenUp {
  const run = findRun(t, runId);
  if (run === null || isActive(run.state)) return { not: 'gone_on' };
  if (run.automation !== undefined) return { not: 'routine' };
  if (!isOwnersOrder(run)) return { not: 'not_owners' };
  // Something that it began outside has no clear end, so nobody can say what is left to do.
  if (run.state === 'outcome_unknown') return { not: 'unknown' };
  if (hasGoneOn(t, run)) return { not: 'gone_on' };
  const next = queueNext(e, t, run.threadId, run.rootId);
  return next === null ? { not: 'gone_on' } : { runId: next };
}

/** Whether that button can do something, asked while the run ends. */
export const mayGoOn = (r: Reader, run: Run, state: RunState): boolean =>
  run.automation === undefined && isOwnersOrder(run) && state !== 'outcome_unknown' && !hasGoneOn(r, run);

const isOwnersOrder = (run: Run): boolean =>
  run.source === 'owner' && run.attended && run.parentId === undefined;

/**
 * What the owner reads when a model gave no whole answer, with one button that sends the same order again. That is never
 * done unasked, as a provider may bill the first request too. False: the order is not one of theirs.
 */
export function offerAgain(t: Tx, run: Run, reason: keyof typeof LOST): boolean {
  if (run.automation !== undefined || !isOwnersOrder(run)) return false;
  // A crash between this notice and the end of the run comes here once more.
  const isSaid = t
    .prepare(
      "SELECT 1 AS n FROM cards WHERE run_id = ? AND kind = 'notice' AND body ->> '$.code' = ? LIMIT 1",
    )
    .get([run.id, BROKE]);
  if (isSaid !== undefined) return true;
  t.putCard({
    ...{ kind: 'notice', threadId: run.threadId, runId: run.id, createdBy: 'engine', labels: NONE },
    body: {
      ...{ code: BROKE, actions: ['go_on', 'ack'] },
      text: `${lostText(reason)} Do you want to try again? The provider may bill the first request as well.`,
    },
  });
  return true;
}

/** Another run has read the talk since, which held this order too; or nothing can be answered here any more. */
export function hasGoneOn(r: Reader, run: Run): boolean {
  const later = r
    .prepare(
      `SELECT 1 AS n FROM runs WHERE thread_id = ? AND rowid > (SELECT rowid FROM runs WHERE id = ?)
         AND handled_by IS NULL LIMIT 1`,
    )
    .get([run.threadId, run.id]);
  const reset = r
    .prepare('SELECT 1 AS n FROM sessions WHERE thread_id = ? AND from_seq > ? LIMIT 1')
    .get([run.threadId, run.inputSeq]);
  const order = r
    .prepare(
      `SELECT 1 AS n FROM messages WHERE thread_id = ? AND run_id = ? AND role = 'owner'
         AND ifnull(blocks ->> '$[0].text', '') <> ? LIMIT 1`,
    )
    .get([run.threadId, run.rootId, REMOVED]);
  const archived = r.prepare('SELECT archived_at AS at FROM threads WHERE id = ?').get([run.threadId])?.[
    'at'
  ];
  return later !== undefined || reset !== undefined || order === undefined || archived !== null;
}
