import type { ActionState, CardKind, JsonObject, Labels, Mode, Needs, Receipt, RunState } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Decision, StoredFacts } from '../policy/types.ts';
import type { Row, SqlDriver, Tx } from '../store/index.ts';
import type { Action, Run } from './types.ts';

/** A transaction, or a read alone. */
export type Reader = Pick<SqlDriver, 'prepare'> | Pick<Tx, 'prepare'>;

export const ACTIVE: readonly RunState[] = ['queued', 'running', 'needs_owner'];
/** Before a condition for one of these states: with exactly these words the database takes the index of the active runs. */
export const OF_ACTIVE = "state IN ('queued', 'running', 'needs_owner') AND";
export const isActive = (s: RunState): boolean => ACTIVE.includes(s);

/** A turn of the owner's own talk, begun by a message of theirs: nothing that another run or a timer began. */
export const isOwnersTurn = (r: Run): boolean =>
  r.source === 'owner' && r.attended && r.parentId === undefined && r.automation === undefined;

/** Only the columns that hold something, under the names of the type. */
const some = (r: Row, names: Readonly<Record<string, string>>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(names).flatMap(([name, column]) => (r[column] === null ? [] : [[name, r[column]]])),
  );
const parsed = <T>(r: Row, column: string): T => JSON.parse(String(r[column])) as T;

export function runOf(r: Row): Run {
  return {
    ...(some(r, {
      ...{ parentId: 'parent_id', automation: 'automation', occurrenceId: 'occurrence_id' },
      ...{ stateReason: 'state_reason', waitRef: 'wait_ref', waitUntil: 'wait_until' },
      ...{ deadlineAt: 'deadline_at', untilAt: 'until_at', leg: 'leg', mandate: 'mandate' },
      ...{ limitSeq: 'limit_seq', aboveReadTo: 'above_read_to' },
      ...{ link: 'link', linkStep: 'link_step', tier: 'tier', strength: 'strength' },
      ...{ requestRef: 'request_ref', answers: 'answers' },
    }) as Partial<Run>),
    ...(r['link_tools'] === null ? {} : { linkTools: parsed<string[]>(r, 'link_tools') }),
    ...(r['needs'] === null ? {} : { needs: r['needs'] as Needs }),
    ...{ id: String(r['id']), rootId: String(r['root_id']), threadId: String(r['thread_id']) },
    ...{ bot: String(r['bot']), space: String(r['space']), source: String(r['source']) },
    origin: r['origin'] as Run['origin'],
    ...{ mode: r['mode'] as Mode, attended: r['attended'] === 1, state: r['state'] as RunState },
    ...{ model: String(r['model']), lane: r['lane'] as Run['lane'] },
    ...{ budgetMicro: Number(r['budget_micro']), spentMicro: Number(r['spent_micro']) },
    ...{ generation: Number(r['generation']), recoveries: Number(r['recoveries']) },
    stepLimit: Number(r['step_limit']),
    ...{ inputSeq: Number(r['input_seq']), createdAt: Number(r['created_at']) },
  };
}

export function actionOf(r: Row): Action {
  return {
    ...(some(r, {
      ...{ intentId: 'intent_id', account: 'account', targetKey: 'target_key', textDigest: 'text_digest' },
      ...{ stateReason: 'state_reason', authorisedBy: 'authorised_by', undoUntil: 'undo_until' },
      dispatchedAt: 'dispatched_at',
      ...{ idempotencyKey: 'idempotency_key', receiptLevel: 'receipt_level' },
    }) as Partial<Action>),
    ...(r['receipt'] === null ? {} : { receipt: parsed<Receipt>(r, 'receipt') }),
    ...{ id: String(r['id']), runId: String(r['run_id']), stepId: String(r['step_id']) },
    ...{ bot: String(r['bot']), space: String(r['space']), machine: String(r['machine']) },
    ...{ tool: String(r['tool']), operation: String(r['operation']), binding: Number(r['binding']) },
    ...{ target: parsed<JsonObject>(r, 'target'), payloadBlob: String(r['payload_blob']) },
    ...{ digest: String(r['digest']), labels: parsed<Labels>(r, 'labels') },
    ...{ facts: parsed<StoredFacts>(r, 'facts'), decision: parsed<Decision>(r, 'decision') },
    ...{ policyVersion: Number(r['policy_version']), epoch: Number(r['epoch']) },
    ...{ state: r['state'] as ActionState, expiresAt: Number(r['expires_at']) },
    createdAt: Number(r['created_at']),
  };
}

export function findRun(r: Reader, id: string): Run | null {
  const row = r.prepare('SELECT * FROM runs WHERE id = ?').get([id]);
  return row === undefined ? null : runOf(row);
}
export function readRun(r: Reader, id: string): Run {
  const run = findRun(r, id);
  if (run === null) throw new XinuError('not_found', 'no such run');
  return run;
}
export function readAction(r: Reader, id: string): Action {
  const row = r.prepare('SELECT * FROM actions WHERE id = ?').get([id]);
  if (row === undefined) throw new XinuError('not_found', 'no such action');
  return actionOf(row);
}
export const actionsWhere = (r: Reader, where: string, p: readonly (string | number)[] = []): Action[] =>
  r.prepare(`SELECT * FROM actions WHERE ${where} ORDER BY id`).all(p).map(actionOf);
/**
 * In the order in which they began: by the number of the row, as an id runs backwards after the clock was put back. The
 * plus keeps the database at the index of the question, where it would go through every run for the order alone.
 */
export const runsWhere = (r: Reader, where: string, p: readonly (string | number)[] = []): Run[] =>
  r.prepare(`SELECT * FROM runs WHERE ${where} ORDER BY +rowid`).all(p).map(runOf);

/**
 * In SQL: the number of the last message that a thread held when it was reset, or 0. What came since has a higher one,
 * which no time can say: the clock may have been put back in between. `thread` is an expression for its id.
 */
export const atReset = (thread: string): string =>
  `ifnull((SELECT x.n FROM events e JOIN messages x ON x.id = e.payload ->> '$.message.id'
     WHERE e.thread_id = ${thread} AND e.type = 'message.created'
       AND e.seq <= (SELECT max(from_seq) FROM sessions WHERE thread_id = ${thread})
     ORDER BY e.seq DESC LIMIT 1), 0)`;

/**
 * In SQL: the number of the last event there is. A row keeps it when it is written, so that it is known what came first
 * whatever the clock showed (CHANGES 1177).
 */
export const HEAD = '(SELECT ifnull(max(seq), 0) FROM events)';
/** In SQL: the number of the event with which a card came, or 0. A message with a higher one came after it. */
export const shownAt = (thread: string, card: string): string =>
  `ifnull((SELECT k.seq FROM events k WHERE k.thread_id = ${thread} AND k.type = 'card.created'
     AND k.payload ->> '$.card.id' = ${card}), 0)`;

/** In SQL: whether this row of `messages` was there before its run began to work, so that all of the run came after it. */
export const wasThereFirst = (m: string): string =>
  `NOT EXISTS (SELECT 1 FROM events e JOIN events c ON c.thread_id = e.thread_id AND c.type = 'message.created'
       AND c.payload ->> '$.message.id' = ${m}.id
     WHERE e.thread_id = ${m}.thread_id AND e.type = 'run.state' AND e.payload ->> '$.runId' = ${m}.run_id
       AND e.payload ->> '$.state' = 'running' AND e.seq < c.seq)`;

export const EXPECTED_BACK = 'expected_back_at';
export function meta(r: Reader, key: string): string | null {
  const row = r.prepare('SELECT value FROM meta WHERE key = ?').get([key]);
  return row === undefined ? null : String(row['value']);
}
export const epochOf = (r: Reader): number => Number(meta(r, 'epoch'));
export const isPaused = (r: Reader): boolean => meta(r, 'paused') !== '0';

/** Those who pause it to change the build, and let go of it again by themselves. */
export const OF_AN_UPDATE: ReadonlySet<string> = new Set(['update', 'rollback']);
/** After a way back only the owner lets the bots go on. So no later update may end this pause as one of its own. */
export const WAY_BACK = 'way_back';

/** Who can hold everything back. Each lets go of its own hold alone, and work goes on when nobody holds it any more. */
export type Holder = 'owner' | 'update' | 'restart' | 'power';
const HOLDERS: readonly Holder[] = ['owner', 'update', 'restart', 'power'];
/** In `meta` a row for each hold, whose value is who asked for it: a device, `host`, or a part of the daemon. */
export const HELD_BY = 'paused_by.';
/** Whatever is no part that lets go by itself waits for the owner, as a restore does. */
export const holderOf = (by: string): Holder =>
  OF_AN_UPDATE.has(by) ? 'update' : by === 'restart' || by === 'power' ? by : 'owner';

/** Who holds everything back now, the owner first. A pause of which nobody is known is ended by the owner alone. */
export function holdsOf(r: Reader): { holder: Holder; by: string }[] {
  if (!isPaused(r)) return [];
  const all = HOLDERS.flatMap((holder) => {
    const by = meta(r, `${HELD_BY}${holder}`);
    return by === null ? [] : [{ holder, by }];
  });
  return all.length === 0 ? [{ holder: 'owner', by: '' }] : all;
}
export const isHeldBy = (r: Reader, holder: Holder): boolean => holdsOf(r).some((h) => h.holder === holder);

/** The holds of the Mac itself: before a restart of it, and on an empty battery (L85b). */
const OF_THE_HOST: ReadonlySet<Holder> = new Set(['restart', 'power']);
/** Nobody has stopped the runs then, so what is at work is put down where it is and goes on afterwards. */
export function isParking(r: Reader): boolean {
  const all = holdsOf(r);
  return all.length > 0 && all.every((h) => OF_THE_HOST.has(h.holder) || h.by === 'update');
}
/**
 * In the place of the process that holds a run: to be put down on purpose, and put down. It is written with the pause, so
 * that taking it up again counts as no crash, whatever happens on the way. Until it is put down its worker may still
 * write what it had on its way.
 */
export const PARKING = 'parking';
export const PARKED = 'parked';

/** An update alone holds it, or the way back from one: nobody has stopped what waits. */
export function isPausedForUpdate(r: Reader): boolean {
  const all = holdsOf(r);
  const own = all.find((h) => h.holder === 'owner');
  return own === undefined ? all.some((h) => h.holder === 'update') : own.by === WAY_BACK;
}

/**
 * When the Mac is expected back after the pause that stands: what devices get as `nextExpectedAt` until then (R-332).
 * Null without one, and once it is over.
 */
export function expectedBackAt(r: Reader, now: number): number | null {
  const at = Number(meta(r, EXPECTED_BACK) ?? 0);
  return at > now && isPaused(r) ? at : null;
}

/** A purge took the content of this action and left a marker. */
export const isBlanked = (a: Action): boolean => 'purged' in a.target;

/** The kinds of cards that such a wait is for. */
export const CARDS_OF: Readonly<
  Record<'question' | 'challenge' | 'sign_in' | 'unlock', readonly CardKind[]>
> = {
  // A bot that asked for the owner at its computer goes on when it was given back (L54).
  question: ['question', 'files', 'screen_help', 'secret_form', 'redact_review', 'file_handoff'],
  challenge: ['challenge'],
  sign_in: ['sign_in'],
  unlock: ['notice'],
};
