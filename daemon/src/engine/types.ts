import type {
  ActionState,
  CardRecord,
  ChangeNote,
  Json,
  JsonObject,
  Labels,
  LeaseRecord,
  MessageBlock,
  Mode,
  Needs,
  Receipt,
  RunState,
  SendTarget,
  UsageQuery,
} from '@xinu/proto';
import { XinuError, errorFields } from '../errors.ts';
import type { AccountKind, Decision, DispatchGate, StoredFacts } from '../policy/types.ts';
import type { Tx } from '../store/index.ts';
import type { RunOrigin } from './origin.ts';
import type { Reader } from './rows.ts';

export type { DispatchGate };

/** A row of `runs`. */
export interface Run {
  id: string;
  rootId: string;
  parentId?: string;
  threadId: string;
  bot: string;
  space: string;
  source: string;
  /** Where it comes from (R-491), fixed when it was made. */
  origin: RunOrigin;
  automation?: string;
  occurrenceId?: string;
  mode: Mode;
  attended: boolean;
  state: RunState;
  stateReason?: string;
  needs?: Needs;
  waitRef?: string;
  waitUntil?: number;
  model: string;
  lane: 'native' | 'runtime';
  deadlineAt?: number;
  /** The hour that the owner named for its end. No wait moves it. */
  untilAt?: number;
  /** The number of the message that has set `budgetMicro`, and 0 for the plan. A limit signed since counts more. */
  limitSeq?: number;
  budgetMicro: number;
  spentMicro: number;
  generation: number;
  recoveries: number;
  /** How many steps it may make, or each of its legs. */
  stepLimit: number;
  /** The leg it is in, from 1. Absent: it works in none, and a limit of its steps ends it. */
  leg?: number;
  inputSeq: number;
  /** How far the run above had read when it began this one. Absent: there is none, or it is from before that was kept. */
  aboveReadTo?: number;
  createdAt: number;
  /** The mandate it works for (R-153): its terms and its balance alone count. */
  mandate?: string;
  /** How it came from another run (L14). Absent: the owner, an automation or a trigger began it. */
  link?: Link;
  /** The step that began it. */
  linkStep?: string;
  /** The tools that it may use, as `<tool>.<operation>`, fixed when it was made. Absent: those of its bot. */
  linkTools?: string[];
  /** Which model of its bot it uses; `primary` when absent. */
  tier?: Tier;
  /** That the bot asked for a strong model for this part of the work. It counts only with Automatic, inside its bounds. */
  strength?: 'strong';
  /** What the owner asked for, as every send for it names it. */
  requestRef?: string;
  /** Of a run below another one: the call that waits for it reads how it ended, or an input tells it. */
  answers?: 'call' | 'input';
}

/** What the version in force of an automation gives its runs (L19, rules 19 to 22). */
export interface AutomationWork {
  /** Separate events can ask the same question about different things. */
  isEvent?: true;
  /** `<tool>`, `<tool>.<operation>` or `mcp:<server>`. Its runs have no others, beside those that tell the owner. */
  tools: string[];
  perRunMicro: number;
  model: 'background' | 'primary';
  /** Its own choice of models, in their order. Empty: that of its bot. */
  models: { provider: string; model: string; profile?: string }[];
  /** What a run begins with, since its session knows nothing of the one before. */
  labels: Labels;
  /** What it was begun for is not in force any more. It uses nothing at all, also not what tells the owner. */
  isOver?: true;
}
/** `result`: the news of a child that ended after its parent. `report`: the same of a task that was handed on. */
export type Link = 'consult' | 'spawn' | 'handoff' | 'result' | 'report';
export type Tier = 'background' | 'primary';

/** A row of `steps`. */
export interface Step {
  id: string;
  runId: string;
  n: number;
  kind: 'model' | 'tool';
  tool?: string;
  operation?: string;
}

/** A row of `actions`. */
export interface Action {
  id: string;
  runId: string;
  stepId: string;
  intentId?: string;
  bot: string;
  space: string;
  tool: string;
  operation: string;
  account?: string;
  binding: number;
  target: JsonObject;
  targetKey?: string;
  machine: string;
  payloadBlob: string;
  textDigest?: string;
  digest: string;
  labels: Labels;
  facts: StoredFacts;
  policyVersion: number;
  decision: Decision;
  epoch: number;
  state: ActionState;
  stateReason?: string;
  authorisedBy?: string;
  undoUntil?: number;
  idempotencyKey?: string;
  receipt?: Receipt;
  receiptLevel?: Receipt['level'];
  dispatchedAt?: number;
  expiresAt: number;
  createdAt: number;
}

/** Before a sentence of ours in `stateReason`, where else there is a code. */
const SAID = 'said:';
/** Why nobody knows what came of an effect: what the tool says of it in words of ours, else the code of the error. */
export function unknownBy(e: unknown): string {
  const because = e instanceof XinuError ? e.details?.['because'] : undefined;
  return typeof because === 'string' ? `${SAID}${because}` : errorFields(e).error;
}
/** The sentence of the tool that stands in the row, if there is one. */
export const saidOf = ({ stateReason }: Pick<Action, 'stateReason'>): string | undefined =>
  stateReason?.startsWith(SAID) === true ? stateReason.slice(SAID.length) : undefined;

/**
 * A receipt that says `unseen` in its `ref`: the thing was taken, and nobody has seen what came of it. That is no end of an
 * effect. It counts as not known until a look has found out, as after a lost answer.
 */
export const isUnseen = (r: Pick<Receipt, 'ref'> | undefined): boolean => r?.ref['unseen'] === true;
/**
 * The same of an action that counts as confirmed. A file online whose receipt says only that it was handed in is one from
 * before a receipt could say `unseen`.
 */
export const endedUnseen = ({ receipt, receiptLevel, target }: Action): boolean =>
  isUnseen(receipt) ||
  (target['online'] === true && receiptLevel === 'submitted' && receipt?.ref['part'] !== true);
/**
 * What the receipt of a confirmed action says of its end, where it says that nobody knows it. No run ends for one of these and
 * no card asks the owner. `unverified`: a site has it, and the page shows the rest. `asked`: somebody was asked to do it, and no
 * look can ever show whether they did. `awaited`: things of the home have not said yet that they did it, and `ref.awaits`
 * names what is still to come (`ActionStates.correct`).
 */
export type OpenEnd = 'unverified' | 'asked' | 'awaited';
export function openEnd(r: Pick<Receipt, 'ref'> | undefined): OpenEnd | null {
  const { outcome, awaits }: JsonObject = r?.ref ?? {};
  if (Array.isArray(awaits)) return 'awaited';
  return outcome === 'unverified' || outcome === 'asked' ? outcome : null;
}

/** What a look has found that an effect did beside its own work, as its receipt names it. */
const STRAYED = {
  hit: 'It came into other rows than its own',
  misplaced: 'The new rows stand between others than they were meant for',
  notKnown: 'Nobody can say what became of',
} as const;
/**
 * The places that it hit, in words. They hold names and values out of a file, so whatever says them is as private and as
 * untrusted as the action.
 */
export const strayedIn = ({ receipt }: Pick<Action, 'receipt'>): string[] =>
  Object.entries(STRAYED).flatMap(([key, says]) => {
    const all = receipt?.ref[key];
    return Array.isArray(all) && all.length > 0 ? [`${says}: ${all.map(String).join('; ')}`] : [];
  });

export interface NewAction {
  /** Its name, when another one that is made with it has to name it (`XTarget.follows`). Without it the engine gives one. */
  id?: string;
  runId: string;
  stepId: string;
  tool: string;
  operation: string;
  machine: string;
  target: JsonObject;
  /** The bytes that go out: the text of a message, or the canonical JSON of the arguments. */
  payload: Uint8Array;
  facts: StoredFacts;
  labels: Labels;
  decision: Decision;
  expiresAt: number;
  /** `accounts.binding` and `meta.epoch` as read BEFORE the target and the facts were; 0 without an account. */
  binding: number;
  epoch: number;
  /**
   * Required for a send: `occ:<occurrence>` or `msg:<message>` from `intentOf`, or, for a release of an errand,
   * `errand:<id>:<n>` and `errand:<id>:final`. The engine compares it whole and reads nothing in it.
   */
  intentId?: string;
}
/** Kept in memory only, so that a prepare that loses leaves no copy on the disk (R-140). */
export interface Frozen {
  readonly action: NewAction;
  readonly digest: string;
  readonly targetKey?: string;
  readonly textDigest?: string;
}

/** What a look at the outside knows of an effect that was done. */
export interface Applied {
  state: 'applied';
  /** For the receipt, as the tool itself would have written it. */
  ref?: JsonObject;
  /** In the transaction that settles the action, and only when nobody has settled it before. */
  keep?: (t: Tx) => void;
}
/** Nothing of it is there, and what was asked for may still come. Until then nobody knows, and then it is asked again. */
export interface NotYet {
  state: 'not_yet';
  until: number;
}
/**
 * Nothing shows it, and nothing says that it was not done: time alone is no proof. The card stays with these words, it is
 * looked for again, and only the owner can close it. `no`: what they say then, by the button for it.
 */
export interface Unsure {
  state: 'unsure';
  text: string;
  no: 'not_there' | 'not_done';
}
/** `in_part`: it was done, and not all of it is there. */
export type LookedUp = 'applied' | 'in_part' | 'not_applied' | 'unknown' | Applied | NotYet | Unsure;

/** What the engine must know of an operation that has an effect outside. */
export interface EffectSpec {
  /** Both may end in `*`; the longest match wins. */
  tool: string;
  operation: string;
  timeoutMs: number;
  /** `engine`: a send of the owner, whose draft card is where it is approved, undone and held. */
  by: 'run' | 'engine';
  /** The target is a SendTarget or a SiteTarget. It has an intent and send keys, and is never tried twice. */
  send?: true;
  /** Reads the live target again. Throws `approval_mismatch`, `host_locked` and the like. */
  precheck?(a: Action): Promise<void>;
  /**
   * In the transaction that dispatches it: whether what the owner has set still lets it go. What it throws ends the action
   * as superseded, with that code.
   */
  still?(r: Reader, a: Action): void;
  /** `payload`: the bytes that were approved, checked against the digest. */
  run?(a: Action, key: string, signal: AbortSignal, payload: Uint8Array): Promise<Receipt>;
  /** Reads only. */
  lookup?(a: Action): Promise<LookedUp>;
  /**
   * What it did can show itself late, so its look-up may say `not_yet` and `unsure`. One whose card is out is looked at
   * again with growing pauses for a week, also after a start and after a pause of everything.
   */
  comesLate?: true | ((a: Action) => boolean);
  /** What the outcome card calls the subject of the change, e.g. `your mail`. */
  about?: string;
  costMicro?(a: Action): number;
}

export const comesLate = (spec: EffectSpec | null | undefined, a: Action): boolean =>
  typeof spec?.comesLate === 'function' ? spec.comesLate(a) : spec?.comesLate === true;

/**
 * Thrown by a `precheck` when nothing is wrong but the moment, as with a Mac that is locked. What the owner has approved stays
 * so, and the engine tries it again until its approval ends.
 */
export class NotNow extends XinuError {}

/** Thrown by an effect only when it is proved that nothing happened outside. */
export class EffectNotApplied extends Error {
  constructor(message = 'the effect did not happen') {
    super(message);
    this.name = 'EffectNotApplied';
  }
}

/** The run went on without this worker. It stops and writes nothing more. */
export class LeaseLost extends Error {
  constructor() {
    super('this worker no longer holds the run');
    this.name = 'LeaseLost';
  }
}

export type StepLimit = 'step_limit' | 'repeated_call' | 'failure_limit';
/** Why a leg of long work was over. */
export type LegEnd = StepLimit | 'deadline';
/**
 * From `beginStep` of a run that works in legs: this one is over, and no step begins before `EngineSignals.nextLeg`. The
 * run is still its worker's. Out of the worker it lets the run wait for the owner (R-338).
 */
export class LegEnded extends Error {
  readonly by: LegEnd;

  constructor(by: LegEnd) {
    super('this leg of the run is over');
    this.name = 'LegEnded';
    this.by = by;
  }
}

/** What a caller of `dispatch` does with the outside. `signal` ends at the timeout and when the run is cancelled. */
export type EffectCall = (
  key: string,
  signal: AbortSignal,
  action: Action,
  payload: Uint8Array,
) => Promise<Receipt>;

/** The only path to an external effect. */
export interface Effects {
  freeze(a: NewAction): Promise<Frozen>;
  insert(t: Tx, f: Frozen): Action;
  propose(a: NewAction): Promise<Action>;
  dispatch(actionId: string, fn: EffectCall): Promise<Action>;
  reconcile(actionId: string): Promise<Action>;
}

/** The lease behind a transition, if any. With `runId` it is good for the actions of that run alone. */
export type Gen = { run: number; runId?: string } | { actionLease: string } | null;

export type Authority = 'policy' | `grant:${string}` | `approval:${string}` | `answer:${string}`;
/** The only writer of `actions.state`. Any other transition throws `conflict`. */
export interface ActionStates {
  /**
   * `answer:`: the words that the owner has typed on the card of a question, for those whom it names. `waits`: a send of a bot
   * that the owner can take back for as long as one of theirs (R-164).
   */
  approve(...a: [t: Tx, id: string, by: Authority, gen: Gen, waits?: boolean]): void;
  refuse(t: Tx, id: string, reason: string, gen: Gen): void;
  expire(t: Tx, id: string): void;
  supersede(t: Tx, id: string, reason: string): void;
  dispatch(t: Tx, id: string, key: string, gen: NonNullable<Gen>): void;
  confirm(t: Tx, id: string, r: Receipt, gen: Gen): void;
  unconfirm(t: Tx, id: string, reason: string, gen: Gen): void;
  fail(t: Tx, id: string, reason: string, gen: Gen): void;
  resolve(t: Tx, id: string, to: 'confirmed' | 'failed', by: 'lookup' | 'owner', ref?: JsonObject): void;
  /** Of a confirmed action whose receipt is `awaited`: more of it has shown itself since. */
  correct(t: Tx, id: string, r: Receipt): void;
  /** Of a mail that is being labelled: the ids of labels that had to be made for it, before the mail itself changes. */
  keepLabelIds(t: Tx, id: string, ids: readonly (string | null)[]): void;
  /** Ends the time in which an approved send can be taken back. */
  release(t: Tx, id: string): void;
}

export interface ActionPurge {
  /** Works in every state and does not wait for the outside. `unresolved`: the action may have taken effect. */
  blank(t: Tx, actionId: string, tombstoneId: string, o?: { digest: true }): { unresolved: boolean };
}

export interface ReviewEnd {
  /** The draft. */
  ref: string;
  state: 'sent' | 'discarded' | 'expired';
  actionId?: string;
}

/** What the run reads when the owner has given a computer back: where things stood, and the owner's own line. */
export interface GivenBack {
  computer: string;
  name: string;
  note: ChangeNote;
  /** Of the note alone. The line is the owner's. */
  labels: Labels;
  line?: string;
}

/** What other lanes tell the engine. */
export interface EngineSignals {
  /** After the commit of a decision. */
  decided(actionId: string): void;
  /** For "Send now", in the transaction of that answer: an approved send that is held. Throws for any other. */
  sendNow(t: Tx, actionId: string): void;
  /** In the transaction that ends the draft. */
  reviewEnded(t: Tx, e: ReviewEnd): void;
  /** In the transaction that raises `accounts.binding`. */
  bindingChanged(t: Tx, account: string): void;
  /**
   * In the transaction that pauses an account. A send of it that the owner has approved goes no more by itself, also not
   * when the pause ends before its undo time does: it waits for "Send now", as after a pause of everything.
   */
  accountPaused(t: Tx, account: string): void;
  /** In the transaction that asks for something newer in its place: nobody has answered this one, and nobody can now. */
  replaced(t: Tx, actionId: string): void;
  /** After the commit of a changed limit. */
  limitChanged(): void;
  /** In the transaction that lets another account answer: what waits for a model looks once more, and not at its time. */
  modelsBack(t: Tx): void;
  /**
   * In the transaction in which the owner gives a computer back. Nothing else ends the wait `owner_takeover` of that run,
   * except a cancel or a stop. It may come before the run waits.
   */
  handedBack(t: Tx, runId: string, back?: GivenBack): void;
  /** In the transaction in which the owner takes a computer of this run: an earlier hand-back ends no wait any more. */
  takenOver(t: Tx, runId: string): void;
  /**
   * In the transaction that decides that long work goes on: the next leg of the same run, whose number it answers. The
   * present one is closed if it was not, and the counters of its steps and its recoveries start afresh; budget, deadline and generation stay. Throws `paused` during a
   * pause, and `conflict` for a run that works in no legs, is being cancelled or has ended.
   */
  nextLeg(t: Tx, runId: string): number;
  /** In the transaction in which the owner answers the card with which long work waits. `by`: their device. */
  answerHold(t: Tx, card: CardRecord, action: 'go_on' | 'stop_here', by: string): void;
  /** In the transaction of the signature that the button `raise` of this card gave. `limitChanged` comes after it. */
  raiseTapped(t: Tx, card: CardRecord): void;
  /** In the transaction that changes what a stored message says: long work is named by its first words. */
  reworded(t: Tx, messageId: string): void;
  /**
   * In the transaction in which the owner wants an order done that was turned down: a new run takes it up under the root
   * of that one, without a second message and with all that was done for it. It does nothing once the talk has gone on.
   */
  takeUp(t: Tx, runId: string): TakenUp;
  /** The same for a run that is over in any other way, when the owner wants the rest of it done. */
  goOn(t: Tx, runId: string): TakenUp;
}
/**
 * `gone_on`: another run has read the talk since, or the order is gone. `unknown`: a step of it has no clear result.
 * `routine`, `not_owners`: it was not the owner who gave the order in this talk, but a routine or something else.
 */
export type TakenUp = { runId: string } | { not: 'gone_on' | 'unknown' | 'routine' | 'not_owners' };

/** A run that another one begins. Everything in it is written by code; no argument of a tool can name any of it. */
export interface NewLinkedRun {
  link: 'consult' | 'spawn' | 'handoff';
  /** The run that begins it, and its step, which begins at most one. */
  from: string;
  stepId: string;
  /** Its own thread, there already. */
  threadId: string;
  bot: string;
  space: string;
  mode: Mode;
  attended: boolean;
  /** 0, for a hand-off and what stands `beside`: what its bot has for any run. */
  budgetMicro: number;
  /** A question that hangs on no work of the run it comes from: a root of its own, with money and an end of its own. */
  beside?: true;
  deadlineAt?: number;
  tools?: string[];
  tier?: Tier;
  strength?: 'strong';
  requestRef?: string;
  answers?: 'call' | 'input';
}
/** Runs that begin others, for the bots that work together (L14). */
export interface LinkedRunsPort {
  begin(t: Tx, n: NewLinkedRun): string;
  /** What the root of this run may still give away: its limit, less what is spent and what its children may still spend. */
  left(r: Pick<Tx, 'prepare'>, runId: string): number;
  /** News for whoever works in the thread of that run; when nobody does, for a run of its own. */
  tell(
    t: Tx,
    runId: string,
    input: Extract<InputEvent, { kind: 'child' | 'task' | 'peer' | 'mac_job' }>,
  ): void;
  /** The call that waited for this run goes on without it: its end comes as an input. */
  answerLater(t: Tx, runId: string): void;
  /** In the caller's transaction: the run and all below it start nothing more. `EngineControl.cancel` has to follow. */
  cancelIn(t: Tx, runId: string, by: string): void;
  /** Resolves when all of that root have ended, within two seconds. */
  cancelTree(rootId: string, by: string): Promise<{ runs: number }>;
}

export interface RunPlan {
  mode: Mode;
  model: string;
  lane: 'native' | 'runtime';
  budgetMicro: number;
  /** 50 when absent. */
  stepLimit?: number;
  /** A limit of its steps ends a leg and not the run (R-338). When absent, it ends the run. */
  inLegs?: boolean;
  /** The plan sign-in the chosen way resolved to, stamped on the run when it starts on the plan lane (R-637 point 5).
   * Absent on a native-lane run. Recorded at the choice, not derived from the settings later. */
  planAccount?: string;
}
export interface RunPlanner {
  plan(run: Run): RunPlan;
  /**
   * What the owner typed or spoke in this message, on a phone or a Mac of theirs, without any word of another hand in it;
   * null when there is none. Only from here comes a limit that the owner named (rule 15 of L87).
   */
  words?(r: Pick<Tx, 'prepare'>, messageId: string): { text: string; at: number } | null;
}

/** As what a run in legs waits with `needs: limit`. `provider`: no model answers now, and it goes on by itself. */
export type HoldReason = 'budget' | 'deadline' | 'no_progress' | 'paused' | 'mandate';
export const PROVIDER = 'provider';
/** Why a run ended that has waited for a model for as long as it may. */
export const NO_MODEL = 'no_model';
/** The way of a run in legs from one leg to the next, for its worker. Each part stands after a crash. */
export interface Legs {
  /** The leg that is over while the next one is not open. Null: the present one goes on. */
  closed(): { leg: number; by: LegEnd; digest?: string } | null;
  /** The same hold on the run for the few steps of a checkpoint, which begin only while the leg is over. */
  readonly aside: RunContext;
  /** Writes the checkpoint of the leg that is over, once, in one transaction with its line for the owner. */
  checkpoint(c: { digest: string; line: string }, fn: (t: Tx) => void): void;
  /**
   * Decides in one transaction whether the work goes on, and opens the next leg with what `fn` writes. Null: it is open.
   * Else what the worker returns: the run waits for the owner.
   */
  next(fn: (t: Tx, leg: number) => void): RunOutcome | null;
}

export type InputEvent =
  | { kind: 'owner_message'; messageId: string }
  | { kind: 'child'; runId: string; state: RunState }
  /** A task that this run or one before it in the thread handed on has ended. */
  | { kind: 'task'; taskId: string }
  /** Something that a run of this thread had left running in the bot's own Mac has ended (L60c). */
  | { kind: 'mac_job'; jobId: string; restart?: true }
  /** A word of the run above to its child. */
  | { kind: 'peer'; messageId: string }
  | { kind: 'decision'; actionId: string; result: string }
  | { kind: 'action_result'; actionId: string; state: string }
  | ({ kind: 'draft' } & ReviewEnd);

export type RunOutcome =
  | { state: 'succeeded' | 'nothing_to_do' }
  | { state: 'failed'; reason: string }
  /**
   * `until: null`: no time ends the wait. That is always so for `owner_takeover`. Of a run in legs that waits for the
   * provider it means that nobody knows, and the engine tries again after a while.
   */
  | { state: 'needs_owner'; needs: Needs; ref: string; until: number | null }
  | { state: 'out_of_budget'; limit: LimitName };

export type ResumedBy =
  'answer' | 'decision' | 'owner_message' | 'child' | 'draft' | 'limit' | 'expired' | 'crash';

export interface RunContext {
  run: Run;
  /** Fires when the run is cancelled, paused, past its deadline or taken from this worker. */
  signal: AbortSignal;
  effects: Effects;
  states: ActionStates;
  budget: Budget;
  /** The disk is below its floor: no new files and no browser. */
  lowDisk: boolean;
  resumed?: { ref: string; by: ResumedBy };
  /** Marks them read. Call it inside `commit`. `later`: messages that stay for the run after this one. */
  takeInputs(t: Tx, later?: readonly string[]): InputEvent[];
  /** These messages stay for the run after this one, also when this one ends before it has read anything. */
  leaveInputs(t: Tx, later: readonly string[]): void;
  onSteer(fn: () => void): void;
  /** Of a run that works in legs. */
  legs?: Legs;
  beginStep(s: { kind: 'model' | 'tool'; tool?: string; operation?: string; argsDigest?: string }): Step;
  endStep(
    id: string,
    r: {
      status: 'done' | 'failed';
      resultBlob?: string;
      settlement?: { ticket: string; usage: NewUsage | null };
    },
    also?: (t: Tx) => void,
  ): void;
  /** Throws LeaseLost when the run went on without this worker. */
  commit(fn: (t: Tx) => void): void;
  /**
   * Ends the run `succeeded` in one transaction with what `fn` writes: code named `by` has done its work, and no model
   * was asked (R-445). What the owner wrote up to the event `readTo` counts as read. When `fn` throws, nothing has
   * happened and the run is still its worker's. After it the worker returns, and nothing of it is written.
   */
  endHandled(o: { by: string; readTo: number }, fn: (t: Tx) => void): void;
}
/** Implemented by the native agent loop (L05). */
export interface RunWorker {
  execute(ctx: RunContext): Promise<RunOutcome>;
}

export type LimitName =
  | 'run'
  | 'automation'
  | 'mandate_day'
  | 'mandate_month'
  | 'bot_day'
  | 'day'
  | 'month'
  | 'unattended_day'
  | 'unattended_month';

export interface NewUsage {
  provider: string;
  model: string;
  /** Uncached input tokens only. */
  input: number;
  cachedRead: number;
  cacheWrite: number;
  output: number;
  /** Billable units by name. */
  units: Record<string, number>;
  requestBytes: number;
  costMicro: number;
  estimated: boolean;
  /**
   * What a request that was refused before any answer would have cost. It is taken as free, so `costMicro` is 0 and no
   * limit counts it; the report names the sum.
   */
  assumedFreeMicro?: number;
}
export interface Reservation {
  runId: string;
  stepId: string;
  attempt: number;
  amountMicro: number;
  /** With provider and model it names the price that was quoted. */
  priceVersion: number;
  /** Whom the request asks, as `usage` names it. A hold that a crash leaves over is counted there. */
  provider?: string;
  model?: string;
  /** The sign-in it goes through, an id of `accounts`. Its usage row names it too. */
  profile?: string;
  requestBytes?: number;
}
export interface Refusal {
  ok: false;
  limit: LimitName;
  spent: number;
  ceiling: number;
  /** Set when the priority of the automation, and not the ceiling, was the cause. */
  mark?: 80 | 90;
}
export interface Budget {
  reserve(r: Reservation): { ok: true; id: string } | Refusal;
  /**
   * `null`: nothing was sent, so the reservation is released. That is taken also from a worker whose run went on or ended
   * without it, and it takes back what the engine had to count in full by then.
   */
  settle(id: string, usage: NewUsage | null): void;
  /**
   * For work that code does behind an answer, such as keeping what the owner said. It names the run it is about, which may
   * have ended, counts as unattended money and not under the limit of that run, and never asks the owner to raise one.
   */
  quiet(): Pick<Budget, 'reserve' | 'settle' | 'ratio'>;
  /**
   * For a request that code makes because the owner asked for it with their own words or a tap, beside a run that may have
   * ended. It counts like one of that run, under every limit that holds for it.
   */
  beside(): Pick<Budget, 'reserve' | 'settle' | 'ratio'>;
  /** The highest number of input tokens for each byte of a request seen for this model; null with no history. */
  ratio(provider: string, model: string): number | null;
  /**
   * What `GET /usage` answers. For a device, the lines by bot, automation and provider leave out the threads that are
   * private to another one (R-127); the days, the limits and the credits stay the owner's whole spending.
   */
  report(deviceId?: string, asked?: UsageQuery): UsageReport;
}

export interface Cost {
  costMicro: number;
  /** Some of it was reckoned here, since the provider did not say what it cost. */
  estimated?: true;
}
export interface UsageReport {
  /** The owner's time zone, which days and months follow. */
  zone: string;
  /** The last 31 days, oldest first. */
  byDay: ({ day: string } & Cost)[];
  /** Of the present month, dearest first. */
  byBot: ({ bot: string } & Cost)[];
  byAutomation: ({ bot: string; automation: string } & Cost)[];
  byProvider: ({ provider: string } & Cost)[];
  limits: {
    limit: LimitName;
    /** The bot or `<bot>/<automation>`, for a limit of one. */
    scope?: string;
    spentMicro: number;
    heldMicro: number;
    ceilingMicro: number;
    leftMicro: number;
    /** The day on which it is reached at the mean of the last 7 days; absent when not before it starts afresh. */
    reachedOn?: string;
  }[];
  credits: { provider: string; loadedMicro: number; leftMicro: number }[];
  /** Of the present month: requests that were refused before any answer and are taken as free. */
  assumedFree: { count: number; wouldCostMicro: number };
  /** By how much the calls in flight can pass their reservations. */
  possibleOverrunMicro: number;
  /**
   * What was asked for, in the stretch [from, to): each request at the time at which it was made (R-157). Without the threads
   * that are private to another device.
   */
  selection: UsageSelection;
}
export interface UsageSelection {
  from: number;
  to: number;
  settledMicro: number;
  /** Reserved for requests that no answer has settled yet. */
  heldMicro: number;
  /** `unknown`: rows from before this was kept, whose run is gone. */
  byAttended: { attended: 'yes' | 'no' | 'unknown'; settledMicro: number; heldMicro: number }[];
  /** Work under no mandate has none of these lines. */
  byMandate: { mandateId: string; settledMicro: number; heldMicro: number }[];
}

/**
 * Pause and resume in parts, for a caller whose own rows must commit with the switch. `EngineControl.pause` and `resume`
 * are the sum of the three.
 */
export interface PauseSwitch {
  /** Before the transaction of a pause: from here on nothing goes out. A resume has no need of it. */
  begin(): void;
  /**
   * The pause that the disk did not take. It stands in memory, is written as soon as there is room, and a mark in a file
   * makes the next start begin paused. Only a resume of the owner ends it before that.
   */
  hold(by: string): void;
  /** Whether such a pause stands, of which the store does not know. */
  readonly isHeld: boolean;
  /**
   * In the caller's transaction: the switch, what a pause holds back, the audit row and the event. The owner, an update, a
   * restart of the Mac and an empty battery each have a hold of their own. `by` says whose this is, and a resume lets go
   * of that one alone: the barrier falls after the commit that ends the last, or when a pause is rolled back.
   * `expectedBackAt`, of a pause before a planned stop, goes to every device as `nextExpectedAt`. It also counts when it
   * comes or changes while the pause stands, and goes with the resume. One that is not ahead is left out.
   */
  write(t: Tx, on: boolean, by: string, expectedBackAt?: number): void;
  /** What still holds everything back, a sentence for each, for the owner. Null: nothing does. */
  stillHeld(r: Pick<Tx, 'prepare'>): string | null;
  /**
   * After the commit, after each repeat and after a transaction that failed. It reads the switch as it is committed: when
   * it is on, what runs has ended within two seconds of `begin`.
   */
  after(): Promise<void>;
}

export type LeaseKind = LeaseRecord['kind'];
export type Lease = LeaseRecord;
export interface ResourceLeases {
  acquire(l: { kind: LeaseKind; runId?: string; resource: string; ttlMs: number }): Lease;
  touch(id: string): void;
  /** Keeps it until then, whatever becomes of its run. */
  pin(id: string, untilMs: number): void;
  /** It ends with its run again, and `ttlMs` from now at the latest unless somebody touches it. */
  unpin(id: string, ttlMs: number): void;
  /** What the thing is now, and while it waits for room its place in the line (null: it is there). */
  note(id: string, o: { resource?: string; place?: number | null }): void;
  release(id: string): void;
  onExpire(kind: LeaseKind, fn: (l: Lease) => Promise<void>): void;
}

/** What the Mac has free now. */
export interface HostProbe {
  sample(): Promise<HostSample>;
}
/**
 * `freeDiskBytes`: where the data lies, within the limit of its volume. `freeOutsideBytes`: what the whole start disk has
 * free, when the data shares it from a volume of its own. `diskBytes`: how much the disk holds that the last of the two speaks
 * of, or the first where there is no second. Without it nobody is told early that the disk fills up.
 */
export interface HostSample {
  loadPerCore: number;
  freeDiskBytes: number;
  freeOutsideBytes?: number;
  diskBytes?: number;
  memory?: HostMemory;
}
/** `freeBytes`: free pages with the file cache. `pressure`: the system's own sign; 1 is normal. `swappedOutBytes`: since its start. */
export interface HostMemory {
  freeBytes: number;
  pressure: number;
  swappedOutBytes: number;
}
/** `tight`: the first to go goes, and nothing large starts. `short`: every large part goes. */
export type MemoryLevel = 'calm' | 'tight' | 'short';
/** `machine`: a bot's own Mac. `reader`: a local model that reads. */
export type Piece = 'try' | 'machine' | 'browser' | 'reader' | 'embedder';
/**
 * `diskBytes`: what its files may still take. `keptBytes`: what of that their volume keeps for them already, so that nobody
 * else sees it as free. `besideBytes`: what goes to the start disk for a while, wherever they lie.
 * `volumeFreeBytes`: what is free where they lie, when they have a volume of their own (R-561).
 */
export interface Need {
  memoryBytes: number;
  diskBytes?: number;
  keptBytes?: number;
  besideBytes?: number;
  volumeFreeBytes?: number;
  /** It stays for good, as the owner chose (R-586, point 3): then it is not the one heavy job of this host. */
  isKept?: boolean;
}
/** `disk`: others need the disk. */
export type Shortage = MemoryLevel | 'disk';
export interface BigPieces {
  readonly level: MemoryLevel;
  /** For how long nothing has said that memory is short. */
  readonly quietMs: number;
  /** Continuous severe pressure, excluding the recovery delay. */
  readonly severeMs: number;
  /** The previous process is gone. Its reservation stays held during the new look. */
  recheckMachine(need: Need): Promise<void>;
  /** At the last look. Null: nobody could say. */
  readonly freeBytes: number | null;
  /**
   * Whether a machine of this limit fits for good: 7 GB stayed free beside it in 95 of 100 looks of the last hour. What a
   * machine that is there holds counts as free.
   */
  fitsForGood(memoryBytes: number): boolean;
  /**
   * Before a large part starts, with the most it may hold and what its files may still grow by. Throws `host_busy` or
   * `disk_low`, and then nothing may be started. What it returns is called once, when the part has ended.
   */
  take(piece: Piece, need: Need): Promise<() => void>;
  /**
   * In `wire`: how the part ends when memory is short. A machine and a try-out are told at `tight` already, the others at `short`. A machine
   * also hears `disk` when others need the disk.
   */
  onShort(piece: Piece, giveUp: (level: Shortage) => void | Promise<void>): void;
  /** What the one who watches this host says of it, for an installation that gives way first. The worse of the two counts. */
  give(level: MemoryLevel): void;
}
/** `engine`: step results and prefixes. `files`: other blobs. */
export type RoomKind = 'engine' | 'files' | 'browser' | 'logs';
export interface Quotas {
  /** Throws `disk_low` when there is no room for this kind. */
  assertRoom(kind: RoomKind): void;
  /** What this kind holds now. */
  report(kind: RoomKind, bytes: number): void;
}

/** What `tool.facts` states for a commit on a desktop (07 section 7). */
export interface DesktopCommit {
  app: string;
  nodeId: string;
  account?: string;
  recipients: string[];
  text?: string;
  attachments: string[];
  deletes: string[];
  control: string;
}
export interface DesktopDestination {
  channel: 'desktop';
  app: string;
  account?: string;
  recipients: string[];
}
/** A form on a web page that sends when a control is pressed (L46a). No connected account is behind it. */
export interface SiteTarget {
  kind: 'site';
  origin: string;
  formDigest: string;
}
/** The columns of `accounts` that say which service a desktop account belongs to. */
export interface AccountRef {
  id: string;
  kind: AccountKind;
  space: string;
  binding: number;
}
export type DesktopTarget = (account: AccountRef, recipients: string[]) => Promise<SendTarget | null>;

export type { Json, Labels, MessageBlock, Receipt };
