import type { ActionState, ErrorCode, Json } from '@xinu/proto';
import { isLookedUp } from '../engine/health.ts';
import { byOwner, sentByEngine } from '../engine/registry.ts';
import {
  type Action,
  EffectNotApplied,
  type OpenEnd,
  endedUnseen,
  isUnseen,
  openEnd,
  saidOf,
  strayedIn,
} from '../engine/types.ts';
import { Quoted, XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { TOOL_CALL } from './call.ts';
import { NeverBegun, Stopped } from './limits.ts';
import { rowOf } from './not-yet.ts';
import type { StoredResult } from './stored.ts';
import type { ActionFacts, Called, Tool, ToolResult, ToolWait, Unsupported } from './types.ts';

/**
 * `ours`: the text was written here, so it has no labels to declare. `unclear`: of a read that broke off when what it
 * carries, such as a text for a page, may have arrived already. `because`: why nobody knows what came of it, in words of
 * ours that may stand in the row.
 */
export type Outcome = ToolResult & {
  code?: ErrorCode;
  unsupported?: Unsupported;
  ours?: true;
  /** Of an `unsupported` that was thrown: what was said of this call, and the row that it named in the table. */
  thrown?: { message: string; row?: string };
  unclear?: true;
  because?: string;
};

export const said = (text: string, code?: ErrorCode): Outcome => ({
  content: [{ type: 'text', text }],
  origin: 'system',
  ours: true,
  isError: true,
  ...(code === undefined ? {} : { code }),
});
export const refused = (code: ErrorCode, text: string): Outcome => said(`${code}: ${text}`, code);
/** What a tool cannot do, in the words of its own table (R-339). Nothing was done. */
export function cannot(tool: Pick<Tool, 'name' | 'notYet'>, row: string): Outcome {
  const unsupported = rowOf(tool, row);
  if (unsupported === undefined) throw new XinuError('tool_failed', `${tool.name} has no such row in notYet`);
  return { ...refused('unsupported', unsupported.what), unsupported, applied: false };
}
/** Thrown by `Tool.facts` when this very call can never be done: the row of `notYet` that says why. Nobody is asked first. */
export class CannotDo extends Error {
  readonly row: string;
  constructor(row: string) {
    super(`this cannot be done: ${row}`);
    this.row = row;
  }
}
/**
 * Thrown by `Tool.facts` for something guarded, where what stands there does not fit the call. That alone tells what stands
 * there, so the policy judges the call by `facts`, and `why` is told only to one that the owner has ordered (R-711).
 */
export class Unfitting extends Error {
  readonly facts: ActionFacts;
  readonly why: XinuError;
  constructor(facts: ActionFacts, why: XinuError) {
    super('what stands there does not fit this call');
    this.facts = facts;
    this.why = why;
  }
}
/** What was tried and led nowhere, with the row that says that no way is left. Only the kind `no_route` says so. */
export function wayless(tool: Pick<Tool, 'name' | 'notYet'>, out: ToolResult, row: string): Outcome {
  const unsupported = rowOf(tool, row);
  if (unsupported?.kind !== 'no_route')
    throw new XinuError('tool_failed', `${tool.name} has no such row of the kind no_route`);
  return { ...out, unsupported };
}
const refusedBy = (e: XinuError, more = ''): Outcome => {
  const row = e.details?.['notYet'];
  const message = `${e.message}${more}`;
  const thrown = { message, ...(typeof row === 'string' ? { row } : {}) };
  return { ...quoted(e, refused(e.code, message)), ...(e.code === 'unsupported' ? { thrown } : {}) };
};
/** Words that name what somebody else has written are no words of ours, in whatever sentence they stand. */
function quoted(e: XinuError, out: Outcome): Outcome {
  if (!(e instanceof Quoted)) return out;
  const told: Outcome = { ...out, ...bearing(e) };
  delete told.ours;
  return told;
}
/** Whose text the message of an error is. */
export const bearing = (e: XinuError): Pick<ToolResult, 'origin' | 'labels'> =>
  e instanceof Quoted
    ? { origin: 'untrusted', ...(e.labels === undefined ? {} : { labels: e.labels }) }
    : { origin: 'system' };
export const stopped = (): Outcome => said('stopped by the owner');

/** What the model may read about any failure. The message of a stranger's error can hold anything. */
export const failure = (e: unknown): Outcome =>
  e instanceof XinuError ? refusedBy(e) : refused('tool_failed', 'the tool failed');

/**
 * A call that broke off before its tool was called. It says that nothing was done: a bare "timeout" reads like the end of
 * a call that may have gone out, and a model then leaves a send undone and tells the owner that all is done.
 */
export function neverRan(e: unknown): Outcome {
  if (e instanceof Stopped) return { ...stopped(), applied: false };
  const why = e instanceof NeverBegun ? e.why : e;
  if (why === null) return { ...stopped(), applied: false };
  const more = '; nothing was done';
  const out =
    why instanceof XinuError ? refusedBy(why, more) : refused('tool_failed', `the tool failed${more}`);
  return { ...out, applied: false };
}

const unknown = (what: string): Outcome =>
  refused('outcome_unknown', `${what}, and nobody knows whether it was done; it is not tried again`);
/** Codes that say only that something broke, not what the tool found. */
const BROKE: ReadonlySet<ErrorCode> = new Set(['tool_failed', 'timeout']);

/**
 * What a call that threw comes to. A read changes nothing, so its failure is all there is to tell. Of anything else a
 * failure is unknown, unless it is proved that nothing was done.
 */
export function brokenOff(e: unknown, reads: boolean): Outcome {
  if (e instanceof NeverBegun) return neverRan(e);
  if (e instanceof EffectNotApplied) return { ...refused('tool_failed', 'nothing was done'), applied: false };
  if (e instanceof Stopped)
    return reads ? { ...stopped(), unclear: true } : unknown('the owner stopped it while it ran');
  const known = e instanceof XinuError;
  if (known && e.details?.['applied'] === false) return { ...failure(e), applied: false };
  const isUnclear = known && (e.code === 'timeout' || e.details?.['applied'] === 'unknown');
  const reason = known ? e.details?.['because'] : undefined;
  const because = typeof reason === 'string' ? { because: reason } : {};
  if (reads) return { ...failure(e), ...(isUnclear ? { unclear: true, ...because } : {}) };
  if (known && !BROKE.has(e.code)) return failure(e);
  const out = unknown(known ? e.message : 'the tool failed');
  return { ...(known ? quoted(e, out) : out), ...because };
}

/**
 * The one way from a stored action to what the model reads. The row decides; what the tool said counts only where it
 * agrees with the row, so a call reads the same at once, after a crash and in the next run.
 */
export function told(a: Action, ran: Outcome | null, row: Outcome): Outcome {
  if (ran === null) return row;
  if (a.state === 'failed') return ran.applied === false ? ran : row;
  if (a.state !== 'confirmed') return row;
  if (ran.isError !== true) return isKnownSince(a, ran) ? seenSince(a, ran) : ran;
  // It was done, and the tool had something to say against it.
  if (ran.receipt === undefined) return row;
  const { origin, labels, receipt } = ran;
  const content = [...row.content, ...ran.content];
  return { content, origin, receipt, isError: false, ...(labels === undefined ? {} : { labels }) };
}

/** Whether the tool did not know yet what came of it, and the row does. */
const isKnownSince = ({ receipt }: Action, ran: Outcome): boolean =>
  receipt !== undefined &&
  openEnd(receipt) === null &&
  (isUnseen(ran.receipt) || openEnd(ran.receipt) !== null);

const inPart = (of: string): string => {
  const limit = of === '' ? '' : `. That is the result of a comparison of ${of}`;
  return `only a part of it is there: the rest was not done, or somebody has changed it since${limit}. Read it again, and tell the owner what is missing`;
};
const qualified = (done: string, of: string): string => (of === '' ? done : `${done}, of ${of}`);
/** What alone was looked at, where that was not all of it. */
const LOOKED_AT: Readonly<Record<string, string | undefined>> = {
  text: 'its text alone',
  cells: 'its cells alone',
  own: 'its own places alone: nobody can say whether something beside them was changed',
};
function partSeen({ receipt }: Action): string {
  const of = receipt?.ref['compared'];
  return typeof of === 'string' ? (LOOKED_AT[of] ?? '') : '';
}
/** Adds the places that it hit. What names them is text out of a file, and no word of ours. */
function withStrayed(a: Action, out: Outcome): Outcome {
  const strayed = strayedIn(a);
  if (strayed.length === 0) return out;
  const text = `${strayed.join('. ')}. Tell the owner which ones`;
  const all: Outcome = { ...out, content: [...out.content, { type: 'text', text }], origin: 'untrusted' };
  delete all.ours;
  return { ...all, labels: out.labels ?? a.labels };
}
/** Nobody had seen what came of it when the tool answered, and a look has found out since. */
const seenSince = (a: Action, ran: Outcome): Outcome => {
  const of = partSeen(a);
  const isIn = a.target['online'] === true || of !== '';
  const done = isIn ? 'it is there' : 'it was done';
  const how = a.receipt?.ref['part'] === true ? inPart(of) : qualified(done, of);
  const text = `it was looked up since: ${how}`;
  return withStrayed(a, { ...ran, content: [...ran.content, { type: 'text', text }] });
};

/** What the owner allowed on a card belongs to the engine: it sends it when the time to take it back is over. */
export const sendsItself = (): Outcome => ({
  ...said(
    'the owner has allowed this, and Xinu Bot sends it itself when the time to take it back is over. It has not gone out yet; do not make this call again',
  ),
  isError: false,
});

/**
 * The tool made it and the process ended before the wait for its card was noted. The card still stands and sends it, so
 * whoever hears "it was not done" would make it a second time.
 */
const onItsCard = (): Outcome => ({
  ...said(
    'this has not gone out yet. It stands on a card of the owner and goes out from there; do not make this call again',
  ),
  isError: false,
});

/**
 * It is not over yet, which is something else than that nobody knows: a bot that passes that on alarms the owner about a
 * send that goes well, or makes it a second time.
 */
const underWay = (): Outcome => ({
  ...said(
    'this is on its way at this moment, and its result is not there yet. Nothing has gone wrong. Do not make this call again',
  ),
  isError: false,
});
const beingLookedUp = ({ target }: Action): Outcome => {
  const back = noUndo(target);
  return {
    ...said(
      `this has gone out, or was about to, and what came of it is being looked up. As soon as that is known you are told, as long as you are at work, and after that a card tells the owner. If it cannot be found out, a card says so. Do not make this call again${back === '' ? '' : `. If it is there: ${back}`}`,
    ),
    isError: false,
  };
};
/**
 * An edit of a file at a service has a number by which it is undone, and that stood in the answer of the tool. Where the
 * row alone tells of the edit, the number is lost, so the owner hears where the file is as it was (L45c, rule 34).
 */
function noUndo({ online, newName }: Action['target']): string {
  if (online !== true) return '';
  return newName === undefined
    ? 'tell the owner that undo is not possible here, and that the history of versions at the service has the file as it was'
    : 'tell the owner that the change is in a new file beside the old one, which is as it was, so there is nothing to undo';
}

/** One send came to nothing, and the owner still has the draft: "it was not done" alone would make the model write it anew. */
const draftStands = (a: Action): Outcome => ({
  ...said(
    `this send did not happen${because(a)}. Its draft is still on a card of the owner, who can change it, send it or put it away there; do not write it again`,
  ),
  isError: false,
});
/** This try came to nothing, and the same draft has gone out by a later one. */
const wentSince = (): Outcome => ({
  ...said('the draft has been sent since, from its card. Do not write it or send it again'),
  isError: false,
});
const NOT_SENT: ReadonlySet<ActionState> = new Set(['refused', 'expired', 'superseded', 'failed']);

/**
 * How an action stands, from rows alone, for the run that goes on after a wait and for the one that comes after an end. What
 * the engine sends from a card is over only when that card is: `wait` names its draft, where the step has kept it.
 */
export function standing(r: Pick<Tx, 'prepare'>, a: Action, wait?: ToolWait): Outcome {
  if (a.state === 'dispatched') return underWay();
  if (isLookedUp(r, a)) return beingLookedUp(a);
  if (!sentByEngine(a)) return outcomeOf(a);
  if (a.state === 'proposed' || a.state === 'approved') return onItsCard();
  if (!NOT_SENT.has(a.state)) return outcomeOf(a);
  // One try came to nothing, and another one can have followed it: the draft knows how it ended.
  const draft = draftBehind(r, a, wait);
  if (draft?.state === 'sent') return wentSince();
  if (draft?.state === 'sending') return underWay();
  return draft?.isOnCard === true ? draftStands(a) : outcomeOf(a);
}

/** By the draft itself, by the action that it or its card had last, or by the step that wrote it. */
function draftBehind(
  r: Pick<Tx, 'prepare'>,
  a: Action,
  wait?: ToolWait,
): { state: string; isOnCard: boolean } | null {
  const draftId = wait?.needs === 'draft_review' ? wait.draftId : '';
  const found = r
    .prepare(
      `SELECT d.state, c.state = 'open' AND d.state NOT IN ('discarded', 'expired') AS is_on_card
       FROM drafts d JOIN cards c ON c.id = d.card_id
       WHERE d.id = ?1 OR d.action_id = ?2 OR c.action_id = ?2 OR ?3 IN (d.step_id, d.context ->> 'step')
       ORDER BY d.id = ?1 DESC, is_on_card DESC LIMIT 1`,
    )
    .get([draftId, a.id, a.stepId]);
  return found === undefined ? null : { state: String(found['state']), isOnCard: found['is_on_card'] === 1 };
}

export function fieldsOf(args: unknown): { op: string; rest: Json } {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return { op: '', rest: args as Json };
  const { op, ...rest } = args as Record<string, Json>;
  return { op: typeof op === 'string' ? op : '', rest };
}

export const waiting = (expiresAt: number): Outcome => ({
  ...said('waiting for the owner'),
  ...{ isError: false, wait: { needs: 'approval', expiresAt } },
});

/** Not before the owner has given the computer back, whenever that is. */
const UNTIL_GIVEN_BACK = Number.MAX_SAFE_INTEGER;
/** The owner has the computer of this run, or has paused it there: the call has not begun and the run stands still. */
export const standsStill = (): Outcome => ({
  ...said('the owner has the computer now'),
  ...{ isError: false, wait: { needs: 'owner_takeover', expiresAt: UNTIL_GIVEN_BACK } },
});
export const givenBack = (): Outcome =>
  refused(
    'owner_in_control',
    'the owner had the computer, or had stopped you for a while, and you may go on now. Nothing of this call was done. What you saw there before may have changed, so look again first',
  );

/** The result of a call that asked to wait where nothing can: it stands, and the wait does not. */
export function withoutWait(out: Outcome): Outcome {
  const rest = { ...out };
  delete rest.wait;
  const text = 'This call cannot wait for an answer here, so none will come. Go on without it.';
  return { ...rest, content: [...out.content, { type: 'text', text }] };
}

/** The card whose answer ends a wait, where one does. */
export const cardOf = (w: ToolWait): string | undefined => ('card' in w ? w.card : undefined);
/** What the engine knows a wait by. */
export function refOf(stepId: string, w: ToolWait): string {
  if (w.needs === 'limit' && w.shown === 'mac_room') return `mac_room:${stepId}`;
  if (w.needs === 'draft_review') return w.draftId;
  if ('cards' in w) return w.cards.join(' ');
  return cardOf(w) ?? (w.needs === 'sign_in' ? w.accountId : undefined) ?? stepId;
}

export const called = (stepId: string, r: StoredResult): Called => ({
  ...{ stepId, isError: r.isError, origin: r.origin, labels: r.labels },
  content: r.stands === undefined ? r.content : [...r.content, { type: 'text', text: r.stands }],
  ...(r.code === undefined ? {} : { code: r.code }),
  ...(r.unsupported === undefined ? {} : { unsupported: r.unsupported }),
  ...(r.ends === undefined ? {} : { ends: r.ends }),
});

const because = (a: Action): string => (a.stateReason === undefined ? '' : ` (${a.stateReason})`);

/** Of what has gone out and has no known end, and of which nobody asks the owner. */
const OPEN: Readonly<Record<OpenEnd, string>> = {
  unverified: 'it was given to the site, and what came of it is not known: look first',
  asked: 'it was asked for, and nobody can say whether it is done: do not call it done',
  awaited:
    'it was sent, and not everything has said yet that it did it. Read how it stands before you say that it is done',
};

/** An action as its row alone tells of it, when no result of the tool is at hand. */
function outcomeOf(a: Action): Outcome {
  const why = saidOf(a);
  switch (a.state) {
    case 'confirmed': {
      const ref = a.receipt?.ref as { part?: unknown } | undefined;
      // The receipt confirms submission only, including for requests made before this version (R-632).
      if (a.tool === 'mail' && a.operation === 'leave_list')
        return {
          ...said(
            'The list was asked to take you off. Removal is still unconfirmed. Do not send the request again.',
          ),
          isError: false,
        };
      const end = openEnd(a.receipt);
      if (end !== null) return { ...said(OPEN[end]), isError: false };
      if (endedUnseen(a)) return unknown('it was taken');
      const back = noUndo(a.target);
      const of = partSeen(a);
      const level = a.receiptLevel === undefined ? '' : `: ${a.receiptLevel}`;
      const done = ref?.part === true ? inPart(of) : qualified(`done${level}`, of);
      return withStrayed(a, { ...said(back === '' ? done : `${done}. Now ${back}`), isError: false });
    }
    case 'refused':
      return said('the owner has refused this');
    case 'expired':
      // What the backup had as waiting can have gone out after it was made.
      if (a.stateReason === 'restore')
        return refused(
          'outcome_unknown',
          'the data was restored from a backup, and nobody knows whether this was done after that backup was made; it is not done by itself now, so ask the owner before you do it again',
        );
      return refused(
        'approval_expired',
        byOwner(a)
          ? 'the owner had allowed it, but its time ran out first, so it was not done'
          : 'the owner did not answer in time, so it was not done',
      );
    case 'superseded':
      return refused('superseded', `things have changed since, so it was not done${because(a)}`);
    case 'failed':
      return refused('tool_failed', 'it was not done');
    case 'proposed':
    case 'approved':
      return refused('conflict', 'it was not done');
    case 'dispatched':
    case 'unconfirmed':
      if (why !== undefined) return unknown(why);
      return refused('outcome_unknown', 'nobody knows whether it was done; it is not tried again');
  }
}

/** The tool that a call means, whichever way it was named. */
export function targetOf(name: string, args: unknown): { name: string; operation: string; args: Json } {
  const { op, rest } = fieldsOf(args);
  if (name !== TOOL_CALL) return { name, operation: op, args: rest };
  const e = (typeof rest === 'object' && rest !== null ? rest : {}) as Record<string, Json>;
  const text = (v: Json | undefined): string => (typeof v === 'string' ? v : '');
  return { name: text(e['name']) || TOOL_CALL, operation: text(e['operation']) || op, args: e['args'] ?? {} };
}
