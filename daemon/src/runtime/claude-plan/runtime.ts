/**
 * `ClaudePlanRuntime` implements the one `AgentRuntime` interface (runtime/types.ts) by driving Claude Code on the
 * owner's subscription through the Claude Agent SDK seam, on the run's `runtime` lane (R-147). It locks the session
 * down, offers only Xinu's tools through the in-process MCP server, checks the init tool list and the subscription
 * source, and — crucially — keeps the native lane's invariants rather than a second path (rulings 1 and 2):
 *
 *  - One `send` is one persisted model step (input blob, budget reserve/settle of one `plan_turn`); every tool call
 *    inside it runs through the ONE executor the native lane uses, with its own effect record, so the kill/step/stop/
 *    approval rules are the executor's (ruling 2).
 *  - The daemon's history is the one truth; the child session is a cache. A live session is reused for the next turn
 *    only while it still holds exactly this history (same prefix, model, profile, tool list); otherwise a fresh session
 *    is opened and the conversation is handed over once, by code, as a record — never the SDK's own disk resume
 *    (ruling 1).
 *  - A private result never reaches a provider that may train (R-114); every outbound text is redacted at the provider
 *    boundary (rule 11); a limit ends the turn rather than offering a second login of the same vendor (standing ruling).
 */
import { mkdir, rm } from 'node:fs/promises';
import type { ErrorBody, Json, Labels } from '@xinu/proto';
import { takesUp } from '../../engine/again.ts';
import { bytesFor } from '../../prompt/estimate.ts';
import { isOwnersTurn } from '../../engine/rows.ts';
import { LeaseLost, LegEnded, type NewUsage, type RunContext } from '../../engine/types.ts';
import { localWhen } from '../../engine/zone.ts';
import { XinuError, errorFields } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import { modelName } from '../../models/names.ts';
import { NOT_IN_PLAN } from '../../models/plan-door.ts';
import type { ContextPolicy, ModelRef, Skipped, TokenUsage } from '../../models/types.ts';
import type { PicturePlace, Pictures } from '../../pictures/types.ts';
import type { LabelStore } from '../../policy/types.ts';
import type { Clock, Redactor } from '../../ports.ts';
import type { Tx } from '../../store/index.ts';
import { unionLabels } from '../../store/tx.ts';
import type { JsonBlob } from '../../tools/stored.ts';
import { type DeclinedBy, type EndReason, type StoredStep, type Tail, isAnswered } from '../context.ts';
import { doneSince, turnedDown, turnsDown, wishIn } from '../declined.ts';
import { Curtain, type Held, type HeldSteps, REFUSED, heldStep } from '../held.ts';
import {
  type Entry,
  type Part,
  bare,
  isAsk,
  joined,
  labelsOf,
  part,
  resultPart,
  textPart,
  withVolatile,
} from '../history.ts';
import { PLAN_BUSY, PLAN_BUSY_WAIT_MS } from '../../engine/plan-busy.ts';
import { NONE } from '../../tools/labels.ts';
import { refOf } from '../../tools/outcome.ts';
import type { Resumed } from '../../tools/types.ts';
import { readTo } from '../input.ts';
import type { NoticeTurn } from '../noticing.ts';
import type { Judging } from '../judging.ts';
import type { PictureReader } from '../picture-reader.ts';
import { noteReader, picturesIn, readAs } from '../pictures.ts';
import { contextPolicy } from '../provider-check.ts';
import type { AgentRuntime, RuntimeEvent, SessionHandle, SessionSpec, TurnInput } from '../types.ts';
import {
  type AdmitCode,
  type AdmitDeps,
  type LeaveDecision,
  type TurnFacts,
  admit,
  needsLeave,
} from './admission.ts';
import type { LeaveRefusal, PlanLeaves, ReservedTurn } from '../plan-leaves.ts';
import { accountDiffers } from './billing.ts';
import { HANDOVER_MAX_CHARS, buildHandover, systemPromptOf } from './handover.ts';
import { toolGate } from './gate.ts';
import { signedOut } from '../plan-logins.ts';
import { type PlanPicture, type ReadForPlan, picturesFor, readForPlan } from '../plan-pictures.ts';
import type { Ready } from './install.ts';
import { lockdown } from './lockdown.ts';
import { buildUserMessage } from './message.ts';
import { type PlanSpec, type SessionState, sameSession } from './plan.ts';
import {
  type LimitInfo,
  type Terminal,
  EventQueue,
  bodyOf,
  brokeOff,
  errorCode,
  finalBody,
  isBadRequest,
  mapUsage,
} from './reader.ts';
import { type InitExpectation, checkInit, readInit, startupDeadline, verifyInit } from './session.ts';
import { closeSignInCards, signInCardReaches } from './sign-in-cards.ts';
import { TurnSpend } from './spend.ts';
import { type ToolReport, buildToolServer, mcpName } from './tool-server.ts';
import type {
  CanUseTool,
  SdkAccount,
  SdkAssistantMessage,
  SdkMcpServerConfig,
  SdkMessage,
  SdkResultMessage,
  SdkUserMessage,
  SubscriptionSession,
  SubscriptionTransport,
} from './transport.ts';

/** Why the vendor says that a message ended which its model would not write. */
const REFUSAL = 'refusal';

/** The assistant-frame errors that mean the plan sign-in itself is bad or gone (LN-7). */
const SIGN_IN_ERRORS = new Set<SdkAssistantMessage['error']>([
  'authentication_failed',
  'oauth_org_not_allowed',
  'account_on_hold',
  'verification_required',
]);

/**
 * The slice of `Contexts` (context.ts) the runtime writes a model step through: the one blob store the native lane uses,
 * so a subscription step reads back like any other. An interface, not the class, so a hermetic test can record it.
 */
export interface StepStore {
  blob(step: StoredStep, labels: Labels, thread: string): JsonBlob;
  swap(t: Tx, stepId: string, to: JsonBlob): void;
  takeBack: HeldSteps['takeBack'];
  /** This conversation's newest step, so a restart can see whether this run's last step already answered (EN-18). */
  tail(threadId: string): Promise<Tail | null>;
  /** How many inputs of this run no answer has ended yet, the newest of them behind the last answer that did. */
  open(runId: string): Promise<number>;
}

/** What a session is opened with, whichever vendor's program is behind it. */
export interface SessionTerms {
  server: SdkMcpServerConfig;
  canUseTool: CanUseTool;
  maxTurns: number;
}

export interface RuntimeDeps {
  /** The Claude Agent SDK. Left out where `openSession` opens another vendor's program. */
  transport?: SubscriptionTransport;
  /**
   * Opens a session of another vendor's program on the owner's plan, locked down in its own way (L32). Its frames are
   * those of `transport.ts`, and everything this runtime holds a session to holds for it too.
   */
  openSession?: (plan: PlanSpec, terms: SessionTerms) => SubscriptionSession;
  /** The vendor's program, as the owner reads it and as the log names it. Default: Claude's. */
  names?: { program: string; log: string };
  redactor: Redactor;
  /** Puts a value of the vault into a text for the one provider that may read it (R-728). */
  fill?: (text: string, by: { thread: string; provider: string; isLocal: boolean }) => string;
  clock: Clock;
  log: Logger;
  /** The model-step store the native lane uses, so a subscription step reads back like any other (ruling 2). */
  contexts: StepStore;
  labels: LabelStore;
  /** What becomes of an answer that may turn the order down (L42e, rules 43 and 44): the one of the native lane. */
  judging: Pick<Judging, 'look'>;
  baseEnv: Readonly<Record<string, string | undefined>>;
  maxTurns: number;
  executable?: string | undefined;
  /** How long to wait for the init frame before giving up on a session that never becomes ready (A5). Default 10s. */
  startupMs?: number | undefined;
  /** What makes a turn admissible on the subscription: provider, space policy and live billing (A4, A7). */
  admit: AdmitDeps;
  /**
   * The owner's signed leaves (R-637). Present for both plans, so the one engine decides for Claude and Codex alike. A
   * turn that needs a leave (not an attended root owner turn) is reserved before the prompt and marked right before it
   * leaves; without this the lane runs attended owner turns alone, as it did before R-637. Absent in older tests.
   */
  planLeaves?: PlanLeaves | undefined;
  /**
   * Says that a run is about to work with this sign-in, and how it is ended when the owner takes the sign-in away. It
   * gives back what is to be called once the run is over, and throws when the sign-in is on its way out (LN-42).
   */
  begins?: ((profile: string, end: () => Promise<void>) => () => void) | undefined;
  /** Where this profile's Claude Code login lives (no secret; Claude Code owns it there). */
  loginDir: (profile: string) => string;
  /** The child's empty working folder for this thread. */
  workDir: (threadId: string) => string;
  /** Whether this profile's provider may train on what it is sent (R-114); `unknown` is treated as yes. */
  trains: (profile: string) => 'no' | 'yes' | 'unknown';
  /** L48: the copies that this model may see, and the note of every other picture. Without it nobody reads pictures. */
  pictures: () => Pictures | null;
  /** Has another model look at pictures, for an owner who chose one for them (BR8-36) or a model that sees none. */
  look: PictureReader['look'];
  /** Whether this model of the plan can be shown a picture. One of which nothing is known cannot. */
  sees: (ref: ModelRef) => boolean;
  /** Reports a reached plan limit to the L04 breaker, so the next message is held back, not sent to a fresh child (N9). */
  reportLimit: (p: { provider: string; profile: string }, resetsAt: number | undefined) => void;
  /** Reports a bad or missing login to the L04 breaker's sign-in cause, so the owner is shown a sign-in card (N17). */
  reportSignInLost: (p: { provider: string; profile: string }, why: string) => void;
  /**
   * Clears the sign-in mark on the next good answer (LN-7), the counterpart to {@link reportSignInLost}. Given the
   * sign-in's heard-generation as it stood when this turn's request began ({@link heardSignIn}), so a good answer clears
   * only the card open at the start, never a newer lost-login card raised while this turn was in flight (BR8-7).
   * Returns false when something newer stands against the sign-in, so the caller leaves the fresher card open.
   */
  reportSignInOk?: ((p: { provider: string; profile: string }, heardSignIn: number) => boolean) | undefined;
  /** Reads the sign-in's current heard-generation, captured at a turn's start for {@link reportSignInOk} (BR8-7). */
  heardSignIn?: ((p: { provider: string; profile: string }) => number) | undefined;
  /**
   * Reports that the login's billing is no longer the plan alone — a frame showed paid overage on, bought credits are
   * required, or the account changed — so the signed "plan-only" statement lapses and the next turn uses the owner's
   * next model instead (LN-4). Default: the time of the lapse is recorded.
   */
  reportBillingLapsed?:
    ((p: { provider: string; profile: string }, why: string, by: 'vendor' | 'sign_in') => void) | undefined;
  /** Reports that the vendor has no such model for this plan, so that the next message goes to another one. */
  reportModelRefused?: ((profile: string, model: string) => void) | undefined;
  /**
   * Remembers, across runs, the signed-in identity the lane last saw for a sign-in, and compares with it. A new run uses a
   * fresh runtime object, so comparing only the in-memory account catches a login swap within one run but not between
   * runs; persisting it lets a run compare against what the run before saw, so a swap over several runs still lapses the
   * plan-only billing (LN-4). Absent in builds (and tests) that do not wire a store.
   */
  rememberAccount?: ((profile: string, account: SdkAccount) => void) | undefined;
  isOtherAccount?: ((profile: string, account: SdkAccount) => boolean) | undefined;
  /** Until when a reached plan limit of this sign-in holds it back, read before a child starts so a held plan is not
   * asked again on a continued run but handed to the owner's next model at once (LN-31). Absent: no pre-start check. */
  planLimited?: ((profile: string) => number | null) | undefined;
  /** What the program says of the allowance and of the end of the sign-in, for the page of the accounts (R-148). */
  noteLimits?: ((profile: string, info: LimitInfo) => void) | undefined;
  noteSignInEnd?: ((profile: string, endsAt: string) => void) | undefined;
  /** The pinned Claude Code version the init frame must report; when set, a different version breaks the session (LN-12). */
  programVersion?: string | undefined;
  /** The owner's time zone, for the plan-limit reset time shown to them (LN-6). Absent: the host zone. */
  zone?: (() => string) | undefined;
  /**
   * A cheap re-check of the installed runtime tree, run before each child start (LN-14): a vendor file changed or added
   * since the daemon's full check is caught here, so the child is never started against a tampered program. When it is
   * omitted the check is skipped (tests inject their own transport and have no installed tree).
   */
  checkInstalled?: (() => Promise<Ready>) | undefined;
  /** How long after an owner stop to wait before force-closing a child that has not stopped on its own. Default 5s. */
  interruptGraceMs?: number | undefined;
  /** How long with no frame from the child before the turn is failed as stalled. Default 90s. */
  idleMs?: number | undefined;
  /** Char budget for the handover record. Default 120k. */
  handoverMaxChars?: number | undefined;
  /**
   * A turn that fails before a word was shown or a tool was used goes to the owner's next model, as at a limit: the
   * program hung or went, the sign-in is over, the vendor has no room. Absent: only a limit does that (R-714).
   */
  passesOnUnanswered?: true | undefined;
}

/** After an owner stop, how long to let the child stop on its own before closing it from here (N8, ruling 7). */
const INTERRUPT_GRACE_MS = 5_000;
/** How long with no frame from the child before the turn is failed as stalled (N8, ruling 7). */
const IDLE_MS = 90_000;
/** After any sign of a reached limit, how long to wait for the result frame before ending the turn as a limit (LN-33). */
const LIMIT_WAIT_MS = 5_000;
const BROKE_LOCKDOWN = 'the runtime broke its lockdown';
/** What says of a turn only that no answer came. Another model may well have one. */
const UNANSWERED: ReadonlySet<ErrorBody['code']> = new Set([
  ...(['provider_auth', 'provider_capacity', 'provider_error', 'timeout'] as const),
]);
/** Below this, a reset time is read as seconds, not milliseconds — the SDK docs give no unit (LN-6). */
const RESET_MS_FLOOR = 1_000_000_000_000;

/** A reset time from the SDK read as milliseconds; a value that looks like seconds (below the floor) is scaled up (LN-6). */
function normalizeReset(resetsAt: number | undefined, now: number): number | undefined {
  if (resetsAt === undefined || resetsAt <= 0) return undefined;
  const at = resetsAt < RESET_MS_FLOOR ? Math.round(resetsAt * 1000) : resetsAt;
  return Number.isSafeInteger(at) && at > now && at <= now + 7 * 86_400_000 ? at : undefined;
}

/** When the limit of this frame is full again, where it says so and that can be. */
export const resetIn = (info: LimitInfo, now: number): number | undefined =>
  normalizeReset(info.resetsAt, now);

/**
 * Carries what this run has asked and not answered out of the handover record and into the live prompt (EN-18, CHANGES
 * 1032): its last `open` inputs, whole and in their order, as they went out the first time. `record` is the rest of the
 * history, including the tool calls that ran, which stays a record not to act on again. Null when there is none of them.
 */
function splitAsked(
  history: readonly Entry[],
  runId: string,
  open: number,
): { record: Entry[]; live: Entry[] } | null {
  const asks = open === 0 ? [] : history.filter((e) => e.run === runId && isAsk(e)).slice(-open);
  if (asks.length === 0) return null;
  const isLive = (e: Entry): boolean => asks.includes(e);
  return {
    record: history.flatMap((e) => (isLive(e) ? only(e, isResult) : [e])),
    live: asks.flatMap((e) => only(e, (p) => !isResult(p))),
  };
}
const isResult = (p: Part): boolean => p.kind === 'result';
const only = (e: Entry, which: (p: Part) => boolean): Entry[] => {
  const parts = e.parts.filter(which);
  return parts.length === 0 ? [] : [{ ...e, parts }];
};

/** What one turn carries while it runs. */
interface Turn {
  ctx: RunContext;
  stepId: string;
  ticket: string | null;
  step: StoredStep;
  labels: Labels;
  ref: ModelRef;
  /** The assistant text streamed so far, kept so the step's output is stored and a kill can restart it. */
  said: string;
  /** The pictures that went out with it. */
  shown: string[];
  /** Set when it saw pictures that the owner meant another model to look at: who was passed over, and why. */
  instead: Skipped[] | null;
  /** Of it, what came since the last call: what the model says to the order in the end. */
  last: string;
  /** Keeps back what may be the beginning of a refusal. */
  curtain: Curtain;
  usage: TokenUsage | null;
  cost: number;
}

/** Why no plan turn is available, in the owner's words, for the `provider_not_allowed` the run falls back on. */
function leaveRefusal(refused: LeaveRefusal): string {
  switch (refused) {
    case 'foreign_origin':
      return 'only the owner’s own work runs on a plan by a leave';
    case 'share_used':
      return 'the leave’s turns for the day are used up';
    case 'account_changed':
      return 'the plan sign-in is another account now';
    case 'waits':
      return 'the owner is being answered on this sign-in';
    case 'no_leave':
      return 'no signed leave covers this run';
    case 'already':
      return 'this turn was already sent on the plan';
  }
}

/** The mark `leave` tells the worker that the next model may go on, as nothing was sent (R-718). */
const refusedByLeave = (refused: LeaveRefusal): ErrorBody =>
  bodyOf('provider_not_allowed', leaveRefusal(refused), { leave: refused });
const BY_LEAVE: ReadonlySet<AdmitCode> = new Set(['no_leave', 'share_used']);
const refusal = ({ code, reason }: { code: AdmitCode; reason: string }): ErrorBody =>
  bodyOf('provider_not_allowed', reason, BY_LEAVE.has(code) ? { leave: code } : undefined);

export class ClaudePlanRuntime implements AgentRuntime {
  readonly #deps: RuntimeDeps;
  readonly #log: string;
  readonly #stop = new AbortController();
  /** Aborted when the owner takes the sign-in away: the plan ends here, and the next model goes on (LN-42). */
  readonly #left = new AbortController();
  /** The start of a child that is under way, which a sign-out waits for so that nothing makes the folder anew. */
  #opening: Promise<void> | null = null;
  /** To be called when this is over; null before the first turn. */
  #over: (() => void) | null = null;
  readonly #steered: Part[] = [];
  readonly #spend = new TurnSpend();
  /** All that was said to the model and by it. */
  #history: Entry[] = [];
  #spec: SessionSpec | null = null;
  #plan: PlanSpec | null = null;
  #expected = new Set<string>();
  #session: SubscriptionSession | null = null;
  #closing: Promise<void> | null = null;
  #identity: SessionState | null = null;
  #reader: Promise<void> | null = null;
  #alive = false;
  /** True once this session's first `init` frame passed the full check; held-back text is released then (LN-2). */
  #verified = false;
  /** The live session's shared message iterator, created at open and continued by the read loop after readInit (LN-2). */
  #iterator: AsyncIterator<SdkMessage> | null = null;
  /** The account the session reported at open (`initializationResult`); a change between sessions lapses billing (LN-4). */
  #account: SdkAccount | null = null;
  #queue = new EventQueue();
  #callNo = 0;
  // Per-turn flags, reset at the start of each send().
  #textIndex = 0;
  /** The tool calls and their results made in this turn, recorded in the step's history so a later session is told (N3). */
  #toolParts: Part[] = [];
  /** The turn in flight, so each tool call can be written into its open step as it finishes (LN-8), not only at close. */
  #current: Turn | null = null;
  /** The plan-leave turn reserved for this send, and whether its prompt was marked as sent (R-637 points 5, 6, 9). */
  #planTurn: ReservedTurn | null = null;
  #planSent = false;
  /** The idle deadline: it fires if the child sends no frame for `idleMs`, failing the turn as stalled (N8). */
  #idle: { cancel(): void } | null = null;
  /** The grace timer that force-closes a child that did not stop on its own after an owner interrupt (N8). */
  #grace: { cancel(): void } | null = null;
  #pendingWait: NonNullable<ToolReport['wait']> | null = null;
  /** The leg of the run was over before a call could begin. */
  #legOver: LegEnded | null = null;
  #privateWithheld = false;
  /** Why a result was withheld this turn: a training provider (`train`) or a space that forbids this provider (`space`). */
  #withheld: 'train' | 'space' | null = null;
  #astray: TurnInput['astray'];
  #bypass: string | null = null;
  #toollistBroken = false;
  #cancelled = false;
  #broken = false;
  #limit: LimitInfo | null = null;
  /** True once an assistant frame or a 429 result reported a rate limit this turn: treated as a reached limit (LN-33). */
  #rateLimited = false;
  /**
   * True once this turn has already reported its reached limit to the L04 breaker, so a terminal built a second time in
   * the same turn — the result frame ends the turn, then the child exits and `#readLoop` ends it again — does not report
   * the limit twice. A second report with no stated reset time would double the breaker's hold at once (1 to 2 minutes,
   * reaching 15 sooner), so a limit is reported exactly once per turn (LN-44).
   */
  #limitReported = false;
  /**
   * After any sign of a reached limit — a "rejected" or `credits_required` frame, or a `rate_limit` error on an
   * assistant frame — the short timer that ends the turn as a limit if no result frame follows, so the next model
   * answers promptly rather than after the long idle deadline (LN-33). Cleared the moment a result arrives or the run
   * stops.
   */
  #limitWaitTimer: { cancel(): void } | null = null;
  /** Number of tool calls in flight, so the idle deadline is paused while a long tool runs (LN-11). */
  #openTools = 0;
  /** The provider ended the last message of the model as refused. */
  #isRefused = false;
  /** A sign-in error seen on an assistant frame this turn; the terminal is `provider_auth` even with no HTTP status (LN-7). */
  #signInError: string | null = null;
  /** The model reported that the request itself is wrong. The result after it may name no status. */
  #isInvalidRequest = false;
  /** The sign-in's heard-generation at this turn's start, so a good answer clears only the card open then (BR8-7). */
  #signInHeardAtStart = 0;
  /** True once the plan limit seen this turn is a bought-credits requirement, told as a limit not a credit error (LN-20). */
  #creditsRequired = false;
  /** The SDK's running total cost at this turn's result, for the vendor estimate (A7); null until the result arrives. */
  #turnTotalCostUsd: number | null = null;

  constructor(deps: RuntimeDeps) {
    this.#log = deps.names?.log ?? 'claude_plan';
    // What a child still says of a sign-in that is gone would hold it back, or name its owner, once more.
    const { signal } = this.#left;
    const { rememberAccount, reportBillingLapsed, reportModelRefused, noteLimits, noteSignInEnd } = deps;
    this.#deps = {
      ...deps,
      reportLimit: (p, resetsAt) => {
        if (!signal.aborted) deps.reportLimit(p, resetsAt);
      },
      reportSignInLost: (p, why) => {
        if (!signal.aborted) deps.reportSignInLost(p, why);
      },
      reportBillingLapsed: (p, why, by) => {
        if (!signal.aborted) reportBillingLapsed?.(p, why, by);
      },
      reportModelRefused: (profile, model) => {
        if (!signal.aborted) reportModelRefused?.(profile, model);
      },
      rememberAccount: (profile, account) => {
        if (!signal.aborted) rememberAccount?.(profile, account);
      },
      noteLimits: (profile, info) => {
        if (!signal.aborted) noteLimits?.(profile, info);
      },
      noteSignInEnd: (profile, endsAt) => {
        if (!signal.aborted) noteSignInEnd?.(profile, endsAt);
      },
    };
  }

  /** A fresh, tool-free reading for Today or a question within a run. No history, tool executor, handover, steering or session reuse. */
  async notice(ref: ModelRef, turn: NoticeTurn): Promise<string | null> {
    const { provider, model } = ref;
    const profile = ref.profile ?? provider;
    const { clock, redactor } = this.#deps;
    const allowed = (): boolean =>
      this.#deps.trains(profile) === 'no' &&
      admit(
        { ownersTurn: turn.ownersTurn, provider, refs: [ref], policy: turn.policy, turn: { ok: true } },
        this.#deps.admit,
      ).ok;
    if (!allowed() || turn.signal.aborted) return null;
    const clean = (text: string): string => redactor.redact(text, 'provider', { thread: turn.threadId }).text;
    const plan: PlanSpec = {
      profile,
      model,
      loginDir: this.#deps.loginDir(profile),
      workDir: this.#deps.workDir(turn.sessionId),
      systemPrompt: clean(turn.system),
    };
    const stop = new AbortController();
    const timer = clock.setTimer(turn.ms, () => stop.abort());
    const signal = AbortSignal.any([turn.signal, stop.signal, this.#left.signal]);
    try {
      this.#over = this.#deps.begins?.(profile, () => this.#leave()) ?? null;
      this.#plan = plan;
      await this.#prepare(plan);
      if (signal.aborted) return null;
      const expected = new Set<string>();
      const session = this.#opened(plan, {
        maxTurns: 1,
        server: { name: 'xinu', version: '1', tools: [], alwaysLoad: true },
        canUseTool: toolGate({ expected, onBypass: () => stop.abort() }),
      });
      this.#opening = this.#initialize(plan, session, signal);
      await this.#opening;
      const iterator = this.#iterator;
      const text = clean(turn.body);
      if (iterator === null || signal.aborted) return null;
      const message: SdkUserMessage = {
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text }] },
      };
      const beforeSend = (): boolean => {
        if (!signal.aborted && allowed() && turn.mark()) return true;
        stop.abort();
        return false;
      };
      if (session.gatesSend === true) session.push(message, beforeSend);
      else if (beforeSend()) session.push(message);
      else return null;
      if (signal.aborted) return null;
      const stopped = this.#untilStopped(signal);
      try {
        const init = await Promise.race([readInit(iterator, clock, this.#deps.startupMs), stopped.over]);
        const want = { expected, model, programVersion: this.#deps.programVersion };
        verifyInit(init, want, this.#deps.log);
        const fits = (words: string): boolean =>
          words.length <= 65_536 &&
          (turn.maxOutputTokens === undefined || Buffer.byteLength(words) <= bytesFor(turn.maxOutputTokens));
        let answer = '';
        while (!signal.aborted) {
          const frame = await Promise.race([iterator.next(), stopped.over]);
          if (frame.done === true) return null;
          const m = frame.value;
          if (m.type === 'system') {
            if (m.subtype === 'init') verifyInit(m, want, this.#deps.log);
            else if ((m.tools?.length ?? 0) > 0) return null;
          } else if (m.type === 'rate_limit_event') {
            const info = m.rate_limit_info;
            if (this.#paidUse(profile, info)) return null;
            this.#deps.noteLimits?.(profile, info);
            if (info.status === 'rejected') {
              this.#holdLimit(profile, info.resetsAt);
              return null;
            }
          } else if (m.type === 'assistant') {
            this.#accountError(profile, m.error);
            if (m.error === 'rate_limit') this.#holdLimit(profile);
            if (m.error !== undefined || m.message.content.some((b) => b.type === 'tool_use')) return null;
          } else if (m.type === 'stream_event') {
            answer += m.event.delta?.text ?? '';
            if (!fits(answer)) return null;
          } else {
            turn.usage({
              ...mapUsage(m),
              provider,
              model,
              units: { plan_turn: 1 },
              costMicro: 0,
              estimated: true,
              requestBytes: 0,
            });
            if (m.api_error_status === 429) this.#holdLimit(profile);
            if (m.api_error_status === 401 || m.api_error_status === 403)
              this.#deps.reportSignInLost({ provider, profile }, 'The plan needs a new sign-in.');
            if (
              signal.aborted ||
              m.is_error === true ||
              m.subtype !== 'success' ||
              m.stop_reason === 'refusal'
            )
              return null;
            const result = answer || m.result || '';
            if (turn.maxOutputTokens !== undefined && (m.usage?.output_tokens ?? 0) > turn.maxOutputTokens)
              return null;
            return result.length > 0 && fits(result) ? result : null;
          }
        }
        return null;
      } finally {
        stopped.end();
      }
    } catch (e) {
      if (!signal.aborted) {
        this.#startLimitBody(e);
        this.#deps.log.error(`${this.#log}.notice`, e, { run: turn.runId });
      }
      return null;
    } finally {
      timer.cancel();
      await this.stop();
    }
  }

  async start(spec: SessionSpec): Promise<SessionHandle> {
    this.#spec = spec;
    this.#history = [...spec.history];
    const first = spec.chain[0];
    if (first === undefined)
      throw new XinuError('invalid_argument', 'claude-plan started with an empty chain');
    const profile = first.profile ?? first.provider;
    this.#plan = {
      model: first.model,
      ...(spec.effort === undefined ? {} : { effort: spec.effort }),
      profile,
      // The system prompt leaves for the provider, so it passes the same outbound filter as native (N6, rule 11).
      systemPrompt: this.#deps.redactor.redact(systemPromptOf(spec.prefix), 'provider', {
        thread: spec.threadId,
      }).text,
      loginDir: this.#deps.loginDir(profile),
      workDir: this.#deps.workDir(spec.threadId),
    };
    this.#expected = new Set(spec.prefix.tools.map((t) => mcpName(t.name)));
    // Capture the sign-in's heard-generation at the turn's start, before any child opens, so a good answer clears only
    // the sign_in card that was open when this request began — not one a newer lost-login raised while this turn was in
    // flight (BR8-7, the same before/after shape the native lane uses in client.ts). Read at the end it would always
    // equal the current generation and so clear even a freshly raised card.
    this.#signInHeardAtStart =
      this.#deps.heardSignIn?.({ provider: this.#deps.admit.subscriptionProvider, profile }) ?? 0;
    return Promise.resolve({ sessionId: spec.sessionId, resumed: spec.history.length > 0 });
  }

  steer(parts: Part[]): void {
    this.#steered.push(...parts);
  }
  interrupt(): void {
    this.#cancelled = true;
    this.#stop.abort();
    void this.#session?.interrupt().catch(() => undefined);
  }
  async stop(): Promise<void> {
    this.#grace?.cancel();
    this.#grace = null;
    this.#clearIdle();
    // Clear any pending limit-wait timer, so a limit seen on a turn that then stopped is never reported late against a
    // run that has already ended (LN-33).
    this.#clearLimitWait();
    this.#queue.finish();
    await this.#closeSession();
    this.#over?.();
  }

  /**
   * The owner takes the sign-in away. The turn ends as at a limit, so that the next model takes the message; a call that
   * waits for the owner's yes goes on waiting. Comes back when the child is gone.
   */
  async #leave(): Promise<void> {
    this.#left.abort();
    this.#clearLimitWait();
    const { code, message, details } = signedOut();
    this.#queue.push(
      this.#pendingWait === null
        ? { type: 'done', reason: 'error', error: bodyOf(code, message, details) }
        : this.#terminal(null),
    );
    this.#queue.finish();
    await this.#opening?.catch(() => undefined);
    await this.#closeSession();
  }

  /** Rejects once the run is stopped, or once its sign-in is taken away. `end` when nobody listens any more. */
  #untilStopped(signal: AbortSignal): { over: Promise<never>; end: () => void } {
    const { promise: over, reject } = Promise.withResolvers<never>();
    const left = this.#left.signal;
    const onStop = (): void => reject(new LeaseLost());
    const onLeft = (): void => reject(signedOut());
    if (left.aborted) onLeft();
    else if (signal.aborted) onStop();
    signal.addEventListener('abort', onStop, { once: true });
    left.addEventListener('abort', onLeft, { once: true });
    const end = (): void => {
      signal.removeEventListener('abort', onStop);
      left.removeEventListener('abort', onLeft);
    };
    return { over, end };
  }

  async *send(input: TurnInput): AsyncGenerator<RuntimeEvent> {
    const ctx = input.run;
    const signal = AbortSignal.any([ctx.signal, this.#stop.signal]);
    try {
      yield* this.#turn(input, ctx, signal);
    } catch (e) {
      if (e instanceof LegEnded) throw e;
      if (e instanceof LeaseLost || signal.aborted) {
        yield { type: 'done', reason: 'interrupted' };
        return;
      }
      this.#deps.log.error(`${this.#log}.turn`, e, { run: input.runId });
      // Keep a known code (unsupported for a lockdown/init failure, tool_failed for a bad tool list) so the worker can
      // tell the owner why; an unknown throw is a fault of ours, as in the native lane, and no model that is away.
      const body =
        e instanceof XinuError ? bodyOf(e.code, e.message, e.details) : finalBody(errorFields(e).error);
      yield { type: 'done', reason: 'error', error: body };
    } finally {
      this.#steered.length = 0;
    }
  }

  #here(): { spec: SessionSpec; plan: PlanSpec } {
    if (this.#spec === null || this.#plan === null)
      throw new XinuError('conflict', 'claude-plan used before start');
    return { spec: this.#spec, plan: this.#plan };
  }

  /** The facts admission reads for this turn, from the spec chain and the live run. */
  #factsFor(ctx: RunContext): TurnFacts {
    const { spec, plan } = this.#here();
    const chosen = spec.chain[0];
    if (chosen === undefined) throw new XinuError('invalid_argument', 'claude-plan turn with an empty chain');
    const base: TurnFacts = {
      // The one `isOwnersTurn` the planner reads, so admission can never disagree with it (R-637 point 12).
      ownersTurn: isOwnersTurn(ctx.run),
      // The provider the resolver chose for this turn; admission checks it against the one this lane serves.
      provider: chosen.provider,
      refs: spec.chain,
      policy: this.#policy(ctx),
    };
    // An attended root owner turn needs no leave (R-637 point 1); every other turn carries the `look` decision, or the
    // standing reservation once this turn has one, so re-checking admission after the reservation takes no second turn.
    return needsLeave(base) ? { ...base, turn: this.#leaveDecision(ctx, plan.profile) } : base;
  }

  /** Whether a leave covers this non-exempt turn: the live reservation if held, else a read-only `look` (point 5). */
  #leaveDecision(ctx: RunContext, account: string): LeaveDecision {
    if (this.#planTurn !== null) return { ok: true };
    if (ctx.run.origin !== 'owner') return { refused: 'foreign_origin' };
    const covers =
      this.#deps.planLeaves?.probe({ id: ctx.run.id, attended: ctx.run.attended }, account) ?? false;
    return covers ? { ok: true } : { refused: 'no_leave' };
  }

  /** Reserves the plan turn for a non-exempt run. Null to go on; a done event when no leave covers it now. */
  #reservePlan(ctx: RunContext, turn: Turn): Extract<RuntimeEvent, { type: 'done' | 'waiting' }> | null {
    const leaves = this.#deps.planLeaves;
    const exempt = isOwnersTurn(ctx.run);
    if (leaves === undefined || exempt) return null;
    const res = leaves.reserve({
      runId: ctx.run.id,
      stepId: turn.stepId,
      attempt: 0,
      account: this.#here().plan.profile,
      attended: ctx.run.attended,
    });
    if ('turn' in res) {
      this.#planTurn = res.turn;
      return null;
    }
    return this.#noTurn(ctx, res.refused);
  }

  /** No turn by the leave. While the owner is on the plan the run waits for it, else its next model goes on (R-718). */
  #noTurn(ctx: RunContext, refused: LeaveRefusal): Extract<RuntimeEvent, { type: 'done' | 'waiting' }> {
    const busy = refused === 'waits' ? this.#planBusyWait(ctx) : null;
    return busy ?? { type: 'done', reason: 'error', error: refusedByLeave(refused) };
  }

  /**
   * The owner-first wait (R-637 point 5). A run the owner did not start, whose work a leave would otherwise cover on this
   * plan sign-in, must NOT draw on it while the owner himself is working or waiting on that very sign-in. Before the turn
   * is begun — so the owner's message is not consumed and no approved call is marked delivered (the same care as a call
   * that still waits, EN-31) — it parks as a real `needs_owner`, needs `limit`, ref `plan_busy`: no card, no push, nothing
   * that says the owner must act. It goes on when the sign-in comes free (oldest waiter first, the engine decides) or when
   * the owner writes in its thread. A total deadline counted from its FIRST wait, never renewed across the running
   * interludes between waits, sends it down its chain this turn instead (never `out_of_budget`). Null: go on as usual.
   */
  #planBusyWait(ctx: RunContext): Extract<RuntimeEvent, { type: 'done' | 'waiting' }> | null {
    const leaves = this.#deps.planLeaves;
    // A turn already holding its reservation proceeds; an exempt owner turn and a foreign-origin run never wait on a leave.
    if (leaves === undefined || this.#planTurn !== null || isOwnersTurn(ctx.run)) return null;
    if (ctx.run.origin !== 'owner') return null;
    const account = this.#here().plan.profile;
    // Only a run a leave would actually carry waits; one with no leave falls to its chain the ordinary way (no_leave).
    if (!leaves.probe({ id: ctx.run.id, attended: ctx.run.attended }, account)) return null;
    if (!leaves.ownerBusy(account, ctx.run.id)) return null;
    const until = leaves.beginWait(ctx.run.id, account) + PLAN_BUSY_WAIT_MS;
    if (this.#deps.clock.now() >= until) {
      // The wait has run its whole span and the owner is STILL on the sign-in. The run does not take the plan out from
      // under him: it drops the mark and falls to its chain this turn — the next model, or an end with the reason on an
      // empty chain (`provider_not_allowed`, never `out_of_budget`), not a reservation beside the owner.
      leaves.dropWait(ctx.run.id);
      return { type: 'done', reason: 'error', error: refusedByLeave('waits') };
    }
    return { type: 'waiting', needs: 'limit', stepId: ctx.run.id, ref: PLAN_BUSY, expiresAt: until };
  }

  #policy(ctx: RunContext): ContextPolicy {
    const { labels } = this.#deps.labels.read(ctx.run.threadId);
    return contextPolicy(labels, ctx.run.space);
  }

  async *#turn(input: TurnInput, ctx: RunContext, signal: AbortSignal): AsyncGenerator<RuntimeEvent> {
    // First of all, as a plan that the owner signed out of is no refusal: the next model takes the message, and what the
    // owner has approved meanwhile runs there (LN-42).
    if (this.#left.signal.aborted) throw signedOut();
    this.#astray = input.astray;
    this.#over ??= this.#deps.begins?.(this.#here().plan.profile, () => this.#leave()) ?? null;
    // Attendance, the space policy and billing can change between turns, so admission runs on every turn (A4, A7).
    const decision = admit(this.#factsFor(ctx), this.#deps.admit);
    if (!decision.ok) {
      // For want of a turn by the leave the next model goes on, so what came for the run stays there for that one.
      const isLeaves = BY_LEAVE.has(decision.code);
      if (!isLeaves) ctx.commit((t) => input.take(t));
      yield { type: 'done', reason: 'error', error: refusal(decision) };
      return;
    }

    // A reached plan limit already holds this sign-in back at the breaker — from a turn before, perhaps a run before. A
    // continued run keeps its lane, so without this check the held plan would be opened and asked again; instead the
    // turn ends as the plan limit before any child is opened, which the worker hands to the owner's next model (LN-31).
    // The owner's message is left unconsumed, exactly as a failed open leaves it (LN-24), so the native lane picks it up
    // and shows it once; nothing is pushed to the held plan, and `reportLimit` is not called again — the hold stands.
    const heldUntil = this.#deps.planLimited?.(this.#here().plan.profile) ?? null;
    if (heldUntil !== null) {
      const zone = this.#deps.zone?.() ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
      yield {
        type: 'done',
        reason: 'error',
        error: bodyOf('provider_quota', `the plan limit is reached; resets ${localWhen(heldUntil, zone)}`, {
          ownText: true,
          resetsAt: heldUntil,
        }),
      };
      return;
    }

    this.#resetTurn();

    // What the owner has since approved (or that ended while the model was told it still waited) runs now, before this
    // turn's own prompt, at the same place the native lane resumes (ruling 3, parity with native.ts:216). An action the
    // owner approved runs here exactly once; a call that still waits re-waits the turn without a new prompt.
    const { spec } = this.#here();
    const resumed = await spec.tools.resume(ctx);
    const stillWaiting = resumed.map((r) => r.result).find((r) => r.wait !== undefined);
    if (stillWaiting?.wait !== undefined) {
      // The call still waits, so the model has learned nothing this turn and no step holds the owner's follow-up.
      // Consume neither the input nor the resumed results here (EN-31): `input.take` would mark the owner's message
      // read and clear stored inputs though nothing reached the model, and `told` would mark a still-waiting call as
      // delivered. Taken together they lost the follow-up silently. Leaving both, the engine sees the unread message
      // and goes on at once — parity with the native lane, which returns the wait and takes nothing (native.ts:235).
      const { needs, expiresAt } = stillWaiting.wait;
      yield {
        type: 'waiting',
        needs,
        stepId: stillWaiting.stepId,
        ref: refOf(stillWaiting.stepId, stillWaiting.wait),
        expiresAt,
      };
      return;
    }

    // This may not be the run's first turn: it goes on after a restart, or as a call that waited has news. A new child
    // knows nothing of either, so look at this run's OWN last step (EN-18, parity with native.ts tail/#follow):
    //   - it ENDED cleanly (`reason === 'end'`): the answer is already stored, and `screen.repair` re-delivers it on a
    //     crash, so with nothing new finish without opening a child or asking again — the owner must not be answered twice.
    //     A refusal that was looked at and kept (`refused`) is such an answer too; one that nobody has judged yet has no
    //     reason.
    //   - it did not end: what the owner asked sits in that step, and in those before it that did not end either. The
    //     handover would otherwise render it as a record line that says "do not act on it". Carry it out of the record
    //     into this turn's prompt ONCE, after the record and before what is new (the tool calls that ran stay in the
    //     record). It is never re-stored (the continuation step holds only what is new), so a crash before the answer
    //     promotes the SAME steps again, never a second copy — the owner's words live only in the step that first held
    //     them. Neither something new nor the end of an approved call stands in its place: that lost the question, or
    //     what was left of it (CHANGES 1032).
    // The test is whether the step ended, not whether its `output` holds anything: `#persistProgress` writes the tool
    // calls of an unfinished turn into `output` with `ref: null` and no reason, so a crash after the first tool call
    // leaves a non-null `output` on a step that never answered — ending on `output !== null` would wrongly finish the
    // run and leave the owner with no answer (OWN-1). This mirrors the native lane, which resumes a turn whose last
    // step has no `ref` set (native.ts #follow).
    let promotion: { record: Entry[]; live: Entry[] } | null = null;
    const tail = await this.#deps.contexts.tail(spec.threadId);
    if (tail !== null && tail.runId === ctx.run.id) {
      // A run whose plan prompt was marked as sent but got no answer never reaches here after a restart: the engine's
      // one start sweep ends it with "Try again" before any worker or lane takes it up (R-637 points 2, 9), so it is
      // never re-sent and the owner is never asked twice. A turn reserved but not marked (the crash came before the
      // prompt) was given back by the same sweep, and its unanswered step is promoted and sent now as usual.
      if (!isAnswered(tail.step))
        promotion = splitAsked(spec.history, ctx.run.id, await this.#deps.contexts.open(ctx.run.id));
      else if (input.input.length === 0 && this.#steered.length === 0 && resumed.length === 0) {
        yield { type: 'done', reason: 'end' };
        return;
      }
    }

    // A run the owner did not start waits here, before anything is consumed, while the owner is on its plan sign-in
    // (R-637 point 5): it takes neither the owner's message nor the resumed results, so its follow-up is never lost.
    const busy = this.#planBusyWait(ctx);
    if (busy !== null) {
      yield busy;
      return;
    }

    // Before a child is opened, which would only wait, and before the step is kept, so that its tools stand right behind it.
    const read = await this.#readByOthers(
      [...(promotion?.live ?? []), ...joined(input.input, this.#steered)],
      ctx,
      signal,
    );

    const { handover, fresh } = await this.#ensureSession(ctx, signal, promotion?.record ?? null);

    // One persisted model step for the whole turn (ruling 2): input blob kept before any prompt leaves. On a promotion
    // the step's own input is what is new alone — the promoted words are pushed below but not re-stored (EN-18).
    const turn = this.#begin(input, ctx, resumed);
    this.#current = turn;
    // A turn that needs a leave is reserved now, by its identity (run, step, attempt), before the prompt (R-637 point
    // 5). A refusal hands the run to its next model. Done here, the standing reservation makes the admission re-check
    // below take no second turn.
    const noLeave = this.#reservePlan(ctx, turn);
    try {
      if (noLeave !== null) {
        this.#close(turn, 'failed', null);
        yield noLeave;
        return;
      }
      // The new input carries its own labels; a space it widened to may forbid this provider, so admission runs once
      // more now that those labels are known, before any prompt leaves (audit N6).
      const after = admit(this.#factsFor(ctx), this.#deps.admit);
      if (!after.ok) {
        this.#close(turn, 'failed', null);
        yield { type: 'done', reason: 'error', error: refusal(after) };
        return;
      }
      const reserved = this.#reserve(turn);
      if (reserved !== null) {
        this.#close(turn, 'failed', null);
        yield reserved;
        return;
      }

      const session = this.#session;
      if (this.#left.signal.aborted) {
        this.#close(turn, 'failed', null);
        throw signedOut();
      }
      if (session === null) throw new XinuError('provider_error', 'claude-plan has no session');

      // The owner stop reaches the turn through the run's abort signal, and must reach the *opening* too: a stop while the
      // init frame is still awaited ends at once, not after the start-up deadline (N8, LN-18, ruling 7).
      const onAbort = (): void => this.#abortTurn();
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
      try {
        // The real program emits nothing until this first message, so push, then read and check the init frame it then
        // sends, holding all text and tool calls back until the full check passes (LN-2). A reused session is verified.
        const open = promotion?.live ?? [];
        const seen = await this.#picturesOf(turn, [...open, ...turn.step.input], read.told, signal);
        const isSeen = (blob: string): boolean => seen.has(blob);
        const message = await buildUserMessage(
          {
            ...{ redactor: this.#deps.redactor, log: this.#deps.log },
            fill: (text) => this.#filled(text, ctx),
            image: (blob) => Promise.resolve(seen.get(blob) ?? null),
          },
          {
            ...{ handover, resumed, runId: ctx.run.id, thread: ctx.run.threadId },
            ...{ open: this.#noted(open, isSeen), input: this.#noted(turn.step.input, isSeen) },
          },
        );
        const sent: { refused?: Terminal } = {};
        const beforeSend = (): boolean => {
          if (
            this.#current !== turn ||
            this.#session !== session ||
            this.#cancelled ||
            this.#left.signal.aborted
          )
            return false;
          const held = this.#heldBack(ctx, signal);
          if (held !== null) {
            sent.refused = held;
            this.#queue.push(held);
            this.#queue.finish();
            return false;
          }
          turn.shown = [...seen.keys()];
          if (seen.size > 0) turn.instead = read.passed;
          this.#deps.pictures()?.sent(ctx.run.id, turn.shown);
          return true;
        };
        if (session.gatesSend === true) session.push(message, beforeSend);
        else if (beforeSend()) session.push(message);
        else {
          this.#close(turn, 'failed', null);
          await this.#closeSession();
          yield sent.refused ?? { type: 'done', reason: 'interrupted' };
          return;
        }
        if (fresh) {
          const started = await this.#becomeReady(signal);
          const failed: Terminal | null = sent.refused ?? started;
          if (failed !== null) {
            const stopped = failed.type === 'done' && failed.reason === 'interrupted';
            this.#close(turn, stopped ? 'done' : 'failed', null);
            yield failed;
            return;
          }
        }
        this.#armIdle();
        let isUnanswered = true;
        for await (const e of this.#drain(turn, signal)) {
          if (e.type === 'tool' || (e.type === 'text' && e.text !== '')) isUnanswered = false;
          const passedOn = isUnanswered ? this.#passedOn(e) : null;
          if (passedOn !== null) {
            yield passedOn;
            continue;
          }
          // The owner reads in a line that the plan looked at what another model was meant to.
          if (e.type === 'done' && e.reason === 'end' && turn.instead !== null)
            yield { type: 'answered', ref: turn.ref, seen: true, passed: turn.instead };
          yield e;
        }
      } finally {
        signal.removeEventListener('abort', onAbort);
        this.#clearIdle();
      }
    } finally {
      // Whatever is thrown between the reservation and the answer, the turn is settled if its prompt went out, else
      // given back (R-637 point 11). On a clean path `#close` already ran, so this is a no-op.
      this.#resolvePlanTurn();
    }
  }

  /**
   * (Re)arm the idle deadline: a child that goes quiet for `idleMs` has stalled, so the turn is failed (N8, ruling 7).
   * While a tool call is in flight the child is legitimately quiet — a build can take minutes — so the deadline is
   * paused until every open call has finished (LN-11); it is re-armed by `#onToolFinished` when the last one returns.
   */
  #armIdle(): void {
    this.#clearIdle();
    if (this.#openTools > 0) return;
    const ms = this.#deps.idleMs ?? IDLE_MS;
    this.#idle = this.#deps.clock.setTimer(ms, () => {
      this.#idle = null;
      if (!this.#alive && this.#session === null) return;
      // A limit is never reached through the idle path: every limit sign arms the short limit-wait (`#armLimitWait`),
      // which ends the turn as a limit well before this 90-second deadline (LN-33).
      this.#deps.log.error(`${this.#log}.idle`, new XinuError('provider_error', 'the runtime went idle'), {});
      void this.#session?.interrupt().catch(() => undefined);
      this.#queue.push({
        type: 'done',
        reason: 'error',
        error: bodyOf('provider_error', 'the runtime went idle', { reason: 'idle' }),
      });
      this.#queue.finish();
    });
  }

  #clearIdle(): void {
    this.#idle?.cancel();
    this.#idle = null;
  }

  /** Abort the turn in flight: mark it cancelled, interrupt the child (force-closing it if it lingers), wake the drain. */
  #abortTurn(): void {
    this.#cancelled = true;
    void this.#session?.interrupt().catch(() => undefined);
    // The child is asked to stop; if it has not closed within the grace window, close it from here (N8, ruling 7).
    this.#armGrace();
    this.#queue.finish();
  }

  /**
   * Pictures take a while to read, in which the owner may have said stop or changed what this provider may get, or which
   * agent the work is kept to.
   */
  #heldBack(
    ctx: RunContext,
    signal: AbortSignal,
  ): Extract<RuntimeEvent, { type: 'done' | 'waiting' }> | null {
    if (signal.aborted) return { type: 'done', reason: 'interrupted' };
    const decision = admit(this.#factsFor(ctx), this.#deps.admit);
    if (!decision.ok) return { type: 'done', reason: 'error', error: refusal(decision) };
    const astray = this.#strays();
    if (astray !== null)
      return { type: 'done', reason: 'error', error: bodyOf('provider_not_allowed', astray) };
    // The durable mark, right before the prompt leaves (R-637 point 6): it looks once more and only then may the prompt
    // go out. A leave taken back, narrowed below what is used, or a sign-in that is another account by now sends nothing.
    // A program that is tested first asks twice; its test has used the turn, which is not given back then.
    if (this.#planTurn !== null) {
      const [leaves, { id }, { profile }] = [this.#deps.planLeaves, this.#planTurn, this.#here().plan];
      const marked = (this.#planSent ? leaves?.goesOn(id, profile) : leaves?.send(id, profile)) ?? {
        ok: true,
      };
      if ('refused' in marked) {
        if (this.#planSent) leaves?.settle(id);
        else if (marked.refused === 'waits') leaves?.release(id);
        this.#planTurn = null;
        return this.#noTurn(ctx, marked.refused);
      }
      this.#planSent = true;
    }
    return null;
  }

  /** Why this plan may not do this part of the work of a bot that is kept to one agent any more (R-736). */
  #strays(): string | null {
    const [self] = this.#here().spec.chain;
    return self === undefined ? null : (this.#astray?.(self) ?? null);
  }

  #resetTurn(): void {
    this.#queue = new EventQueue();
    this.#planTurn = null;
    this.#planSent = false;
    this.#textIndex = 0;
    this.#toolParts = [];
    this.#pendingWait = null;
    this.#legOver = null;
    this.#privateWithheld = false;
    this.#bypass = null;
    this.#toollistBroken = false;
    this.#cancelled = false;
    this.#limit = null;
    this.#rateLimited = false;
    this.#limitReported = false;
    this.#clearLimitWait();
    this.#turnTotalCostUsd = null;
    this.#openTools = 0;
    this.#isRefused = false;
    this.#signInError = null;
    this.#isInvalidRequest = false;
    this.#creditsRequired = false;
    this.#withheld = null;
  }

  /**
   * After any sign of a reached limit — a "rejected" or `credits_required` frame, or a `rate_limit` error on an
   * assistant frame — wait briefly for the result frame; if it never comes, end the turn as a limit so the next model
   * answers promptly rather than after the long idle deadline (LN-33). Re-arming while already armed keeps the first
   * timer, so the wait is not extended by a second sign.
   */
  #armLimitWait(): void {
    if (this.#limitWaitTimer !== null) return;
    // While a tool call is in flight the child is legitimately quiet, as with the idle deadline (LN-11): a build can
    // take minutes, so the 5-second limit-wait would end the turn and cut the tool off. Hold off here; `#onToolFinished`
    // re-arms the wait once the last open call returns, so a limit still ends the turn promptly once nothing is running
    // (fifth look, point 9).
    if (this.#openTools > 0) return;
    const queue = this.#queue;
    this.#limitWaitTimer = this.#deps.clock.setTimer(LIMIT_WAIT_MS, () => {
      this.#limitWaitTimer = null;
      if (this.#queue !== queue) return; // a new turn has started; this timer is stale
      queue.push(this.#terminal(null));
      queue.finish();
    });
  }

  #clearLimitWait(): void {
    this.#limitWaitTimer?.cancel();
    this.#limitWaitTimer = null;
  }

  /**
   * True once this turn has seen a sign of a reached limit on a frame: a "rejected" or `credits_required` frame, or a
   * `rate_limit` error on an assistant frame. A 429 on the result frame is read from the result itself in
   * {@link #terminal}. Asked at every way a turn can end (a result, the child exiting, the stream breaking, the idle
   * deadline) so a limit is never lost and the sign-in is always held with the next model asked (LN-33).
   */
  #limitSeen(): boolean {
    return this.#creditsRequired || this.#limit?.status === 'rejected' || this.#rateLimited;
  }

  // -- The session (ruling 1)

  /**
   * Reuse the live session when its identity still matches; otherwise open a fresh one (not yet verified) and return the
   * handover text. `fresh` says a new session was opened, so the turn must push the message and then become ready (LN-2).
   */
  async #ensureSession(
    ctx: RunContext,
    signal: AbortSignal,
    recordHistory: readonly Entry[] | null = null,
  ): Promise<{ handover: string | null; fresh: boolean }> {
    const { spec, plan } = this.#here();
    const want: SessionState = {
      threadId: spec.threadId,
      lastStepTold: this.#identity?.lastStepTold ?? null,
      prefixDigest: spec.prefix.sha256,
      model: plan.model,
      ...(plan.effort === undefined ? {} : { effort: plan.effort }),
      profile: plan.profile,
      tools: [...this.#expected],
    };
    if (
      this.#session !== null &&
      this.#session.singleTurn !== true &&
      this.#alive &&
      this.#verified &&
      this.#identity !== null &&
      sameSession(this.#identity, want)
    ) {
      return { handover: null, fresh: false }; // the live session already holds this history; send only the new input
    }
    await this.#closeSession();
    this.#opening = this.#openSession(ctx, signal);
    await this.#opening;
    this.#identity = want;
    return {
      // On a promotion the owner's unanswered words are carried as the live question below, so the record handed over
      // here leaves them out — otherwise the model would read them twice, once as a "do not act" record (EN-18).
      handover: buildHandover(recordHistory ?? spec.history, {
        now: this.#deps.clock.now(),
        maxChars: this.#deps.handoverMaxChars ?? HANDOVER_MAX_CHARS,
        noteOf: this.#noteOf,
        goesOn: takesUp(ctx.run) || spec.history.some((e) => e.run === ctx.run.id),
      }),
      fresh: true,
    };
  }

  #closeSession(): Promise<void> {
    // A sign-out deadline ends the wait, not the close. Keep the writer until it has actually stopped.
    return (this.#closing ??= this.#finishSession().finally(() => {
      this.#closing = null;
    }));
  }

  async #finishSession(): Promise<void> {
    this.#grace?.cancel();
    this.#grace = null;
    const session = this.#session;
    this.#iterator = null;
    this.#alive = false;
    this.#verified = false;
    if (session !== null) {
      await session.close();
      await this.#reader?.catch(() => undefined);
      this.#session = null;
    }
    this.#reader = null;
    // Remove the child's working folder so no conversation scratch is left on disk outside a purge (LN-10, LN-16). The
    // login folder is kept — it holds the sign-in. Best-effort: a failure to remove must not break the close.
    if (this.#plan !== null)
      await rm(this.#plan.workDir, { recursive: true, force: true }).catch(() => undefined);
  }

  /** No plan runs on this Mac alone. */
  #filled(text: string, { run }: RunContext): string {
    const provider = this.#deps.admit.subscriptionProvider;
    return this.#deps.fill?.(text, { thread: run.threadId, provider, isLocal: false }) ?? text;
  }
  #noStart(e: unknown): string {
    return `the ${this.#deps.names?.program ?? 'Claude'} runtime did not initialise (${errorFields(e).error})`;
  }

  #opened(plan: PlanSpec, terms: SessionTerms): SubscriptionSession {
    const { openSession, transport, baseEnv, executable } = this.#deps;
    if (openSession !== undefined) return openSession(plan, terms);
    if (transport === undefined) throw new XinuError('unsupported', 'there is no program for this plan');
    return transport.open(
      lockdown(plan, { ...terms, baseEnv, ...(executable === undefined ? {} : { executable }) }),
    );
  }

  /** The full check the init frame is held to (LN-12): the tool list, the model and the pinned program version. */
  #initExpectation(): InitExpectation {
    const { plan } = this.#here();
    return {
      expected: this.#expected,
      model: plan.model,
      ...(this.#deps.programVersion === undefined ? {} : { programVersion: this.#deps.programVersion }),
    };
  }

  /**
   * Opens the child session and does the early part of the readiness check (`initializationResult`: the account), but
   * does NOT read the `init` frame — the real program emits it only after the first message, so `#becomeReady` reads it
   * once the turn has pushed (LN-2). On a login that will not even initialise, this throws before any prompt leaves.
   */
  async #openSession(ctx: RunContext, signal: AbortSignal): Promise<void> {
    const { spec, plan } = this.#here();
    await this.#prepare(plan);
    const host = {
      run: () => ctx,
      executor: spec.tools,
      redactor: this.#deps.redactor,
      fill: (text: string) => this.#filled(text, ctx),
      mayTrain: this.#deps.trains(plan.profile) !== 'no',
      // A result's own labels decide whether this provider may see it, under the same filter admission uses (N6).
      maySee: (labels: Labels | undefined): boolean => {
        if (labels === undefined) return true;
        const policy = contextPolicy(labels, ctx.run.space);
        // The child runs the chosen model, chain[0]. A result this context allows only to another sign-in or model of
        // the same provider must still be withheld, so filter the chosen model alone, not the whole chain (EN-17, N6).
        const self = spec.chain[0];
        return (
          self !== undefined &&
          this.#deps.admit
            .allowed([self], policy)
            .some((r) => r.provider === this.#deps.admit.subscriptionProvider)
        );
      },
      // The id is built from the STEP, not the run: one send is one step, so two sends in a run (e.g. before and after an
      // approval, each a fresh runtime whose counter restarts at 1) get distinct ids and never two results of one id —
      // which a vendor refuses, and which could cross a send's result with a look-up's (LN-29).
      nextCallId: () => `${this.#current?.stepId ?? ctx.run.id}:plan:${(this.#callNo += 1)}`,
      onStarted: (callId: string, name: string, summary: string) =>
        this.#onToolStarted(callId, name, summary),
      astray: () => this.#strays(),
      onFinished: (report: ToolReport) => this.#onToolFinished(report),
      fatal: (e: unknown) => {
        // The next leg needs what this turn came to, so its step is closed as answered and the end is passed on (L87).
        if (e instanceof LegEnded) this.#legOver ??= e;
        this.#abortTurn();
      },
    };
    const { server, expected } = buildToolServer(spec.prefix.tools, host);
    this.#expected = new Set(expected);
    const gate = toolGate({ expected: this.#expected, onBypass: (name) => this.#onBypass(name) });
    // It was taken away while the folders were made; the sign-out waits, and removes them.
    if (this.#left.signal.aborted) throw signedOut();
    const session = this.#opened(plan, { server, canUseTool: gate, maxTurns: this.#deps.maxTurns });
    await this.#initialize(plan, session, signal);
  }

  async #prepare(plan: PlanSpec): Promise<void> {
    // Before each child start, re-check the installed runtime tree is unchanged since the daemon's full check (LN-14):
    // a vendor file changed or planted since then must never be started. A failure ends the turn with a plain reason.
    const check = this.#deps.checkInstalled;
    if (check !== undefined) {
      const ready = await check();
      if (!ready.ready) throw new XinuError('unsupported', ready.reason);
    }
    // Make both folders with mode 0700 before opening: the child's cwd must exist or the process will not start, and
    // the login folder holds the sign-in. The work folder is removed again on close (LN-3, LN-10, LN-16).
    await mkdir(plan.loginDir, { recursive: true, mode: 0o700 });
    await mkdir(plan.workDir, { recursive: true, mode: 0o700 });
  }

  async #initialize(plan: PlanSpec, session: SubscriptionSession, signal: AbortSignal): Promise<void> {
    this.#session = session;
    this.#iterator = session.messages()[Symbol.asyncIterator]();
    this.#verified = false;
    // The early check: confirm the child initialised, and note the account so a swap to another login lapses billing
    // (LN-4). The authoritative apiKeySource/tools/model are checked on the init frame, after the first message.
    // `initializationResult()` can hang on a login that neither answers nor errors, so it is raced against the start-up
    // deadline and an owner stop: a hang ends the turn `unsupported`, a stop ends it at once (LN-24).
    const { promise: deadline, cancel: cancelDeadline } = startupDeadline(
      this.#deps.clock,
      this.#deps.startupMs,
    );
    const stopped = this.#untilStopped(signal);
    let result;
    try {
      result = await Promise.race([session.initializationResult(), deadline, stopped.over]);
    } catch (e) {
      await this.#closeSession();
      if (e instanceof LeaseLost || signal.aborted) throw e;
      // A hung start, or a reached-limit frame before `init`, holds the sign-in briefly and hands on to the next model
      // rather than retrying the same silent child every start (LN-33); a structured `unsupported` (wrong model, tool
      // list) is kept as-is so the owner reads the real reason. A raw refusal of `initializationResult()` — the login
      // will not even initialise — is treated like a hung start, for the same reason: dead-ending the owner's message
      // on a bare start failure, with no next model, is worse than a brief hold and a fall to the next model (LN-33).
      if (e instanceof XinuError) {
        const limit = this.#startLimitBody(e);
        if (limit !== null) throw new XinuError('provider_quota', limit.message, limit.details);
        throw e;
      }
      const asStart = new XinuError('unsupported', this.#noStart(e), { startTimeout: true });
      const limit = this.#startLimitBody(asStart);
      if (limit !== null) throw new XinuError('provider_quota', limit.message, limit.details);
      throw asStart;
    } finally {
      cancelDeadline();
      stopped.end();
    }
    // A swap to another login lapses the signed billing, so the next turn re-checks it (LN-4). The published account
    // block carries no stable id, so identity is the owner's email and organization together; a change in either, once
    // both sessions reported them, is a different login. A blank field on one side is not read as a change. The identity
    // to compare against is the one this runtime already saw, or — on a run's first open, when a fresh runtime has none
    // yet — the one a previous run persisted, so a swap between runs lapses too, not only one within a single run.
    const account = result.account;
    const swapped =
      account !== null &&
      (this.#account === null
        ? this.#deps.isOtherAccount?.(plan.profile, account) === true
        : accountDiffers(this.#account, account));
    // Lapse the signed billing BEFORE the new identity is remembered (BR8-2). The lapse and the remember are two
    // separate store transactions, so a crash between them must not leave the new login stored as the one the owner
    // signed plan-only: with the lapse first, a crash leaves the OLD identity and the lapse, so the next turn sees the
    // swap again and the plan stays held until the owner signs afresh; with the remember first, a crash would store the
    // new login with the old signed yes still in force and run it without a fresh choice.
    if (swapped) this.#lapseBilling(plan.profile, 'the signed-in account changed', 'sign_in');
    // Remember the new identity even on a swap, so a later swap back is seen as a change too.
    if (account !== null) {
      this.#account = account;
      this.#deps.rememberAccount?.(plan.profile, account);
    }
    if (swapped) {
      // A different login answered than the one the owner signed as plan-only. The billing is already lapsed above;
      // close the child (nothing is pushed to the unexpected login), and END this turn as a held plan so the worker
      // hands it to the owner's next model — rather than failing the turn, which left the owner's message answered by
      // nobody until the message after it (LN-4). The owner message is not consumed, so the next model picks it up here.
      await this.#closeSession();
      throw new XinuError(
        'provider_auth',
        'The signed-in account changed. Confirm the new account before using this plan again.',
        { ownText: true, reason: 'plan_changed' },
      );
    }
  }

  /**
   * Read and check the first `init` frame, which the real program emits only after the first message. Returns a terminal
   * to end the turn on failure (the child is closed and nothing is shown), or null once the session is verified and the
   * read loop has taken over. A stop during the wait ends it at once rather than after the start-up deadline (LN-18).
   */
  async #becomeReady(signal: AbortSignal): Promise<Terminal | null> {
    const iterator = this.#iterator;
    const session = this.#session;
    if (iterator === null || session === null)
      return { type: 'done', reason: 'error', error: bodyOf('provider_error', 'claude-plan has no session') };
    const stopped = this.#untilStopped(signal);
    try {
      const init = await Promise.race([
        readInit(iterator, this.#deps.clock, this.#deps.startupMs),
        stopped.over,
      ]);
      verifyInit(init, this.#initExpectation(), this.#deps.log);
      this.#alive = true;
      this.#verified = true;
      this.#reader = this.#readLoop(iterator);
      return null;
    } catch (e) {
      await this.#closeSession();
      if (e instanceof LeaseLost || signal.aborted) return { type: 'done', reason: 'interrupted' };
      // A hung start, a reached-limit frame before `init`, or a raw error thrown reading the first frame (the child died
      // or the transport broke before `init`) all end as a held limit that hands on to the next model (LN-33, BR8-5):
      // dead-ending the owner's message on a bare start failure, with no next model, is worse than a brief hold and a
      // fall. A structured error of our own — a wrong model or tool list from verifyInit, readInit's own `unsupported`,
      // a limit frame — is kept as-is so the owner reads the real reason (or the hold fires through #startLimitBody).
      const start =
        e instanceof XinuError ? e : new XinuError('unsupported', this.#noStart(e), { startTimeout: true });
      const limit = this.#startLimitBody(start);
      if (limit !== null) return { type: 'done', reason: 'error', error: limit };
      return { type: 'done', reason: 'error', error: bodyOf(start.code, start.message, start.details) };
    } finally {
      stopped.end();
    }
  }

  /**
   * A start that hung (no `init` within the deadline, `startTimeout`) or a reached-limit frame before `init`
   * (`planLimitFrame`): both end the turn as a held plan limit, not a bare `unsupported`, so the sign-in is held briefly
   * (or until the frame's reset) and the owner's next model answers (LN-33). Returns the owner-facing limit body and
   * reports the hold, or null when `e` is neither.
   */
  #startLimitBody(e: unknown): ErrorBody | null {
    const details =
      e instanceof XinuError
        ? (e.details as
            | { startTimeout?: boolean; planLimitFrame?: boolean; planPaidUse?: boolean; resetsAt?: number }
            | undefined)
        : undefined;
    const plan = this.#plan;
    if (plan === null) return null;
    // Paid use reported before `init` (paid overage, or a bought-credits requirement) means the plan would spend real
    // dollars: lapse the signed plan-only billing so the next turn uses the owner's next model and the plan is not
    // retried until the owner signs the plan question anew, exactly as the post-init paths do (LN-45). The lapse already
    // holds the sign-in at the breaker, so the limit is not reported a second time below (that would double the hold).
    const paidUse = details?.planPaidUse === true;
    if (paidUse) this.#lapseBilling(plan.profile, 'paid use was reported before the runtime became ready');
    if (details?.startTimeout !== true && details?.planLimitFrame !== true) return null;
    // A limit frame before `init` carries the vendor's own reset time; pass it, and the hold stands until then. A plain
    // hung start has no reset: pass no time, so the breaker uses its own hold that doubles on a start that keeps hanging
    // (1 minute, then 2, up to 15), instead of a fixed one minute that never backs off and costs 60 silent seconds again
    // and again (fifth look, point 7). The first hang is still about a minute, because the breaker's own first hold is.
    const stated = normalizeReset(details.resetsAt, this.#deps.clock.now());
    if (!paidUse)
      this.#deps.reportLimit(
        { provider: this.#deps.admit.subscriptionProvider, profile: plan.profile },
        stated,
      );
    const zone = this.#deps.zone?.() ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
    const when = stated === undefined ? '' : `; resets ${localWhen(stated, zone)}`;
    const what =
      details.planLimitFrame === true
        ? paidUse
          ? `the plan needs bought credits to continue${when}`
          : `the plan limit is reached${when}`
        : `the plan did not start in time; it is held briefly${when}`;
    return bodyOf('provider_quota', what, {
      ownText: true,
      ...(stated === undefined ? {} : { resetsAt: stated }),
    });
  }

  /** A tool call has started: pause the idle deadline (the child is legitimately quiet while it runs, LN-11). */
  #onToolStarted(callId: string, name: string, summary: string): void {
    this.#openTools += 1;
    this.#clearIdle();
    this.#queue.push({ type: 'tool', callId, name, phase: 'started', summary });
  }

  #accountError(profile: string, err: SdkAssistantMessage['error']): void {
    if (err !== undefined && SIGN_IN_ERRORS.has(err)) {
      this.#signInError ??= err;
      this.#deps.reportSignInLost(
        { provider: this.#deps.admit.subscriptionProvider, profile },
        `the model reported ${err}`,
      );
    } else if (err === 'billing_error') {
      this.#lapseBilling(profile, 'the model reported a billing error');
    }
  }
  #paidUse(profile: string, info: LimitInfo): 'overage' | 'credits' | null {
    if (info.isUsingOverage === true || info.overageInUse === true) {
      this.#lapseBilling(profile, 'paid overage is already in use');
      return 'overage';
    }
    if (info.errorCode === 'credits_required') {
      this.#lapseBilling(profile, 'the plan needs bought credits to continue');
      return 'credits';
    }
    if (info.overageEnabled === true) {
      this.#lapseBilling(profile, 'paid overage was turned on');
      return 'overage';
    }
    return null;
  }

  /** Report each limit once, even when the child exits just after its result. */
  #holdLimit(profile: string, raw?: number): number | undefined {
    const resets = normalizeReset(raw, this.#deps.clock.now());
    if (!this.#limitReported) {
      this.#limitReported = true;
      this.#deps.reportLimit({ provider: this.#deps.admit.subscriptionProvider, profile }, resets);
    }
    return resets;
  }

  /**
   * Lapse the signed plan-only billing for this sign-in, so the next turn uses the owner's next model (LN-4), and take
   * back any leave that ran unattended work on this plan: the vendor refusing the plan, or the account having been
   * swapped under it, ends the leave with one notice (R-637 point 14). `by` is what the leave records; `cause` is what
   * the owner is told.
   */
  #lapseBilling(profile: string, why: string, by: 'vendor' | 'sign_in' = 'vendor'): void {
    const lapse = this.#deps.reportBillingLapsed;
    if (lapse !== undefined) lapse({ provider: this.#deps.admit.subscriptionProvider, profile }, why, by);
    // The vendor refusing the plan is a stop the owner is not present for, so `end` tells him once; a swap (by 'sign_in')
    // is the owner's own act in the app, which the thrown answer already reports, so `end` leaves it silent.
    this.#deps.planLeaves?.end(profile, by);
  }

  #onToolFinished(report: ToolReport): void {
    this.#openTools = Math.max(0, this.#openTools - 1);
    // The last open call returned: let the idle deadline run again while the model thinks (LN-11). If a limit was seen
    // while the tool ran, arm the short limit-wait now, so the turn ends as that limit rather than waiting out the long
    // idle deadline (fifth look, point 9).
    if (this.#openTools === 0 && this.#alive) {
      if (this.#limitSeen()) this.#armLimitWait();
      else this.#armIdle();
    }
    this.#queue.push({
      type: 'tool',
      callId: report.callId,
      name: report.name,
      phase: 'finished',
      summary: report.summary,
    });
    // Record the call, and its result when there is one, in this turn's history so a later session's handover is told
    // the tool ran (N3). A call that only waits for the owner carries no result yet; its record is the call alone.
    const labels = report.result?.labels ?? NONE;
    // Store redaction on the model's own output before it is recorded, so a secret the model wrote into a tool's
    // arguments never reaches a saved step (BR8-3). What the program is sent is already redacted on the way out, and
    // tool results are cleaned where they are recorded, so what is left here is the model's own text -- parity with the
    // native lane (answer.ts redactJson(.., 'store')).
    const whose = { thread: this.#here().spec.threadId, inMemory: true } as const;
    // Under their own name, so that every field of them is looked at (`WHOLE`).
    const { value } = this.#deps.redactor.redactJson({ args: report.args }, 'store', whose);
    const { args } = value as { args: Json };
    this.#toolParts.push(
      part('bot', { type: 'tool_call', id: report.callId, name: report.name, args }, labels),
    );
    if (report.result !== null) this.#toolParts.push(resultPart(report.callId, report.result));
    // Write the call (and its result) into the open step now, not only when the whole turn closes (LN-8): if the daemon
    // dies between a tool's send and the turn's end, the step already records it, so a resumed turn hands the next child
    // the finished call rather than issuing it a second time (N3). Best-effort — a lost lease ends the turn anyway.
    if (this.#current !== null) this.#persistProgress(this.#current);
    if (report.privateWithheld === true) {
      this.#privateWithheld = true;
      if (report.withheld !== undefined) this.#withheld = report.withheld;
    }
    if (report.astray !== undefined) {
      // The result is kept, and the program would ask its model with it: it is stopped before it gets it.
      this.#queue.push({
        ...{ type: 'done', reason: 'error' },
        error: bodyOf('provider_not_allowed', report.astray),
      });
      this.#queue.finish();
      void this.#session?.interrupt().catch(() => undefined);
      this.#armGrace();
    }
    if (report.wait !== undefined) {
      this.#pendingWait = report.wait;
      // The run waits for the owner; end the child's turn now rather than let it answer past the wait (rule 9). As with
      // an owner stop, a child that does not stop on its own within the grace window is force-closed, so a lingering
      // child cannot keep working while its approval card stands open (LN-18, ruling 7).
      void this.#session?.interrupt().catch(() => undefined);
      this.#armGrace();
    }
  }

  /**
   * Show or clear the owner's sign-in card for this sign-in (LN-7, A1). On a lost sign-in a single `sign_in` card goes up
   * for the account — the same error on every message does not pile up a second, and a second talk of the SAME audience
   * does not either, since a sign-in is lost for the account, not for one thread. But the dedup is by audience, not
   * across every thread: a card raised in a talk private to one device is never seen in a shared space, so a talk of
   * another audience that meets the same lost sign-in still gets its own prompt (`signInCardReaches`), telling it nothing
   * of the private talk. On the next good answer every open card for the account is superseded, wherever it sits, and the
   * breaker mark cleared, so no talk is left with a dead card once the login works again. Nothing in the daemon made this
   * card for a model before (audit N17, "on any lane"); the card is created in the thread that met the lost sign-in.
   */
  #settleSignIn(turn: Turn, lost: boolean): void {
    const { spec, plan } = this.#here();
    const accountId = plan.profile;
    // On a good answer, clear the sign-in mark the turn carried from its start. The clear reports whether anything
    // newer now stands against the sign-in — a lost-login raised while this turn was in flight. Only when nothing newer
    // stands may the open card be superseded, so an older finishing turn never wipes a fresher lost-login card (BR8-7).
    const mayClearCard =
      lost ||
      (this.#deps.reportSignInOk?.(
        { provider: this.#deps.admit.subscriptionProvider, profile: accountId },
        this.#signInHeardAtStart,
      ) ??
        true);
    turn.ctx.commit((t) => {
      if (lost) {
        if (!signInCardReaches(t, accountId, spec.threadId))
          t.putCard({
            ...{ kind: 'sign_in', threadId: spec.threadId, runId: turn.ctx.run.id, createdBy: 'engine' },
            ...{
              labels: NONE,
              body: {
                ...{ accountId, of: 'model_plan' as const },
                reason: this.#signInError ?? 'the sign-in is no longer good',
              },
            },
          });
      } else if (mayClearCard) closeSignInCards(t, accountId);
    });
  }

  /** Force-close the child if it has not stopped on its own within the grace window (after a stop or a wait, LN-18). */
  #armGrace(): void {
    const grace = this.#deps.interruptGraceMs ?? INTERRUPT_GRACE_MS;
    this.#grace?.cancel();
    this.#grace = this.#deps.clock.setTimer(grace, () => {
      this.#grace = null;
      if (this.#session !== null) this.#closeInBackground();
    });
  }

  #closeInBackground(): void {
    void this.#closeSession().catch((e: unknown) => this.#deps.log.error(`${this.#log}.close`, e));
  }

  async #readLoop(iterator: AsyncIterator<SdkMessage>): Promise<void> {
    try {
      for (;;) {
        const step = await iterator.next();
        if (step.done === true) {
          this.#alive = false;
          // The child exited. If a limit was seen this turn, end as that limit — holding the sign-in and handing on to
          // the next model — rather than finishing with an incomplete answer that leaves the message unanswered and the
          // next message going the same way (LN-33).
          if (this.#limitSeen()) {
            this.#clearLimitWait();
            this.#queue.push(this.#terminal(null));
          }
          this.#queue.finish();
          return;
        }
        this.#onMessage(step.value);
        if (this.#broken) {
          this.#queue.finish();
          // The close joins this reader, so the reader must not wait for it.
          this.#closeInBackground();
          return;
        }
      }
    } catch (e) {
      this.#deps.log.error(`${this.#log}.reader`, e);
      this.#alive = false;
      // A stream that breaks after a limit was seen ends as that limit, so the next model answers, rather than as a
      // generic stream failure that leaves the message unanswered and repeats on the next one (LN-33).
      if (this.#limitSeen()) {
        this.#clearLimitWait();
        this.#queue.push(this.#terminal(null));
      } else {
        this.#queue.push({
          type: 'done',
          reason: 'error',
          error: bodyOf('provider_error', 'the stream failed'),
        });
      }
      this.#queue.finish();
    }
  }

  #onMessage(msg: SdkMessage): void {
    // Any frame proves the child is still working, so the idle deadline starts over — unless a tool is in flight, when
    // `#armIdle` keeps it paused (N8, LN-11).
    if (this.#idle !== null) this.#armIdle();
    switch (msg.type) {
      case 'system':
        // A non-init system frame (compaction boundary, status, mcp update) is not an authoritative tool list (A6).
        if (msg.subtype !== 'init') return;
        // A later `init` frame is re-checked in full — login, Xinu server, model, pinned version and tool list — so a
        // mid-session change of any of them breaks the session, not only a changed tool list (LN-12).
        {
          const reason = checkInit(msg, this.#initExpectation());
          if (reason !== null) {
            this.#toollistBroken = true;
            this.#breakNow(finalBody(BROKE_LOCKDOWN, { reason }));
          }
        }
        return;
      case 'rate_limit_event': {
        const info = msg.rate_limit_info;
        const { plan } = this.#here();
        const paid = this.#paidUse(plan.profile, info);
        if (paid === 'overage') {
          this.#breakNow(
            bodyOf('provider_not_allowed', 'paid overage is on, so the plan could spend real dollars'),
          );
          return;
        }
        if (paid === null) this.#deps.noteLimits?.(plan.profile, info);
        if (paid === 'credits' || info.status === 'rejected') {
          this.#creditsRequired = paid === 'credits';
          this.#limit = info;
          this.#armLimitWait();
        }
        return;
      }
      case 'stream_event': {
        const delta = msg.event.delta;
        if (typeof delta?.stop_reason === 'string') this.#isRefused = delta.stop_reason === REFUSAL;
        if (
          msg.event.type === 'content_block_delta' &&
          delta?.type === 'text_delta' &&
          delta.text !== undefined
        )
          this.#queue.push({ type: 'text', index: this.#textIndex, text: delta.text, done: false });
        return;
      }
      case 'assistant':
        this.#onAssistant(msg);
        return;
      case 'result':
        this.#clearLimitWait(); // the result arrived, so the limit-wait is moot (LN-33)
        this.#turnTotalCostUsd = msg.total_cost_usd ?? null;
        if (typeof msg.credential_expires_at === 'string')
          this.#deps.noteSignInEnd?.(this.#here().plan.profile, msg.credential_expires_at);
        if (typeof msg.stop_reason === 'string') this.#isRefused = msg.stop_reason === REFUSAL;
        this.#queue.push({ type: 'usage', ref: this.#here2ref(), usage: mapUsage(msg), costMicro: 0 });
        this.#queue.push(this.#terminal(msg));
        return;
      default:
        // An unknown frame type (the SDK adds new ones often) is logged and ignored, never treated as a breach (LN-12).
        this.#deps.log.info(`${this.#log}.frame`, { type: (msg as { type?: string }).type ?? 'unknown' });
        return;
    }
  }

  /** Read an assistant frame: a sign-in/billing error on it (LN-7, LN-4), and a tool_use for a name we did not offer (LN-12). */
  #onAssistant(msg: SdkAssistantMessage): void {
    const { plan } = this.#here();
    const err = msg.error;
    this.#accountError(plan.profile, err);
    if (err === 'model_not_found') {
      this.#breakNow(this.#notInPlan());
    } else if (err === 'rate_limit') {
      // A rate-limit error carried on the frame is a reached limit, like a 429 or a "rejected" frame: the turn ends as a
      // limit, the sign-in is held and the next model answers (LN-33). Arm the short wait so that if the stream then
      // goes silent instead of sending a result, the turn still ends as a limit, not after the long idle deadline.
      this.#rateLimited = true;
      this.#armLimitWait();
    } else if (err === 'invalid_request') {
      this.#isInvalidRequest = true;
    }
    // A tool_use block for a name outside Xinu's set is a bypass attempt even though the gate denies it; close now
    // rather than let the session keep working and a later send go through (LN-12).
    for (const block of msg.message.content)
      if (block.type === 'tool_use' && !this.#expected.has(block.name)) this.#onBypass(block.name);
  }

  /** A tool outside Xinu's set was requested (by the gate or seen on a frame): break the lockdown and close at once. */
  #onBypass(name: string): void {
    this.#bypass ??= name;
    this.#breakNow(finalBody(BROKE_LOCKDOWN));
  }

  /** End the turn with this error and mark the session broken, so the read loop closes the child at once. */
  #breakNow(error: ErrorBody): void {
    this.#broken = true;
    // A turn that was stopped ends as stopped, whatever is found as it stops.
    if (!this.#cancelled) this.#queue.push({ type: 'done', reason: 'error', error });
  }

  /**
   * The end of a turn of which nothing was shown and nothing was done, in the form of a limit, so that the next model
   * answers now (R-714). Null: it stays as it is. A lost sign-in was reported already and has its card; after anything
   * else the plan rests for a moment, or the next message would wait as long.
   */
  #passedOn(e: RuntimeEvent): RuntimeEvent | null {
    if (this.#deps.passesOnUnanswered !== true || e.type !== 'done' || e.reason !== 'error') return null;
    const code = e.error?.code;
    if (code === undefined || !UNANSWERED.has(code)) return null;
    // It did what it must not be able to. That is told as what it is.
    if (this.#hasBroken()) return null;
    const { plan } = this.#here();
    const program = this.#deps.names?.program ?? 'Claude';
    if (code === 'provider_auth')
      return {
        ...{ type: 'done', reason: 'error' },
        error: bodyOf('provider_quota', `the sign-in at ${program} is no longer good`, { ownText: true }),
      };
    this.#deps.reportLimit(
      { provider: this.#deps.admit.subscriptionProvider, profile: plan.profile },
      undefined,
    );
    return {
      ...{ type: 'done', reason: 'error' },
      error: bodyOf('provider_quota', `the program of ${program} gave no answer; it is held briefly`, {
        ownText: true,
        // The next model may have an answer. This one is not asked again for the same (R-707).
        ...(code === 'provider_error' && e.error?.retryable === false ? { isFinal: true } : {}),
      }),
    };
  }

  /** The vendor has no such model for this plan. The form is that of a limit, so that the next model answers now. */
  #notInPlan(): ErrorBody {
    const { plan } = this.#here();
    this.#deps.reportModelRefused?.(plan.profile, plan.model);
    return bodyOf(
      'provider_quota',
      `${modelName(plan.model)} is ${NOT_IN_PLAN}, so it is passed over for now`,
      {
        ownText: true,
      },
    );
  }

  #here2ref(): ModelRef {
    const { plan } = this.#here();
    return { provider: this.#deps.admit.subscriptionProvider, model: plan.model, profile: plan.profile };
  }

  /** The turn's terminal event. `null` result: a mid-session failure (tool-list change) with no result frame. */
  #terminal(r: SdkResultMessage | null): Terminal {
    const wait = this.#pendingWait;
    if (wait !== null)
      return {
        type: 'waiting',
        needs: wait.needs,
        stepId: wait.stepId,
        ref: wait.ref,
        expiresAt: wait.expiresAt,
      };
    if (this.#hasBroken()) return { type: 'done', reason: 'error', error: finalBody(BROKE_LOCKDOWN) };
    if (this.#privateWithheld) {
      // Name the real reason (LN-20): a private result held from a training provider, or a result a contributing
      // space does not allow this provider to see at all.
      const why =
        this.#withheld === 'space'
          ? 'a result was withheld because a contributing space does not allow this provider to see it'
          : 'a private result may not go to a provider that may train';
      return { type: 'done', reason: 'error', error: bodyOf('provider_not_allowed', why) };
    }
    if (this.#cancelled) return { type: 'done', reason: 'interrupted' };
    // Every shape of a reached limit ends the same way (LN-33): a "rejected" frame, a bought-credits requirement, a
    // `rate_limit` error on an assistant frame, or an HTTP 429 on the result. All hold the sign-in and hand on to the
    // next model; only a bought-credits requirement is worded as such, the rest as a reached plan limit.
    const limited429 = r?.is_error === true && r.api_error_status === 429;
    if (this.#limitSeen() || limited429) {
      const { plan } = this.#here();
      const resets = this.#holdLimit(plan.profile, this.#limit?.resetsAt);
      // The reset time is shown to the owner, so it reads as a clock in their zone, not a UTC ISO stamp (LN-6).
      const zone = this.#deps.zone?.() ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
      const when = resets === undefined ? '' : `; resets ${localWhen(resets, zone)}`;
      // Name it honestly: an included-plan limit is reached, or the plan now needs bought credits to go on (LN-20).
      const base = this.#creditsRequired
        ? `the plan needs bought credits to continue${when}`
        : `the plan limit is reached${when}`;
      // An approved action that already ran this turn (a send the owner approved) before the limit is finished work; say
      // so, or the owner reads only "the plan limit is reached" and may ask for it a second time (LN-35).
      const approvedRan = this.#toolParts.some((p) => p.block.type === 'tool_result');
      const what = approvedRan ? `${base}. What you approved was done.` : base;
      return {
        type: 'done',
        reason: 'error',
        // `ownText` so the worker shows this plan-specific sentence, not the native "credit used up" (LN-20).
        error: bodyOf('provider_quota', what, {
          ownText: true,
          ...(resets === undefined ? {} : { resetsAt: resets }),
        }),
      };
    }
    // The program may call a refusal an error of the request. It is an answer, and `#drain` has it judged.
    if (this.#isRefused && this.#signInError === null) return { type: 'done', reason: 'end' };
    // The program asks one address alone, so what is not found there is the model.
    if (r?.is_error === true && r.api_error_status === 404 && this.#signInError === null)
      return { type: 'done', reason: 'error', error: this.#notInPlan() };
    // A sign-in error carried on an assistant frame ends the turn as a lost sign-in even when the result has no HTTP
    // status (LN-7); otherwise the HTTP status of the failed request decides the code.
    if (r?.is_error === true || this.#signInError !== null) {
      const code = this.#signInError !== null ? 'provider_auth' : errorCode(r?.api_error_status ?? null);
      // 401/403, or an authentication_failed frame, means the plan sign-in is bad or gone: tell the L04 breaker so the
      // owner gets a sign-in card, rather than a bare error with no way forward (N17, LN-7). `#onAssistant` already
      // reported a frame-borne sign-in error, so only report here for the HTTP-status path, to report exactly once.
      if (code === 'provider_auth' && this.#signInError === null) {
        const { plan } = this.#here();
        this.#deps.reportSignInLost(
          { provider: this.#deps.admit.subscriptionProvider, profile: plan.profile },
          `the request failed with HTTP ${r?.api_error_status ?? '401/403'}`,
        );
      }
      const what = `the request failed (${code})`;
      // A limit of the program's own says `is_error` as well, and has no status.
      const isOwnLimit = r !== null && r.subtype !== 'success' && !brokeOff(r);
      const isWrong = this.#isInvalidRequest || isBadRequest(r?.api_error_status ?? null);
      const isFinal = code === 'provider_error' && (isWrong || isOwnLimit);
      return { type: 'done', reason: 'error', error: isFinal ? finalBody(what) : bodyOf(code, what) };
    }
    if (r?.subtype === 'success') return { type: 'done', reason: 'end' };
    const why = r?.subtype ?? 'the turn did not end';
    const error = brokeOff(r) ? bodyOf('provider_error', why) : finalBody(why);
    return { type: 'done', reason: 'error', error };
  }

  // -- The model step (ruling 2)

  #begin(input: TurnInput, ctx: RunContext, resumed: readonly Resumed[]): Turn {
    const { spec } = this.#here();
    const { id: stepId } = ctx.beginStep({ kind: 'model' });
    const ref = this.#here2ref();
    // A call the owner has approved has now run; record its result in this turn's history, beside the call the earlier
    // turn already recorded (N3), so a later session's handover is told what became of it.
    for (const r of resumed)
      if (r.result.wait === undefined) this.#toolParts.push(resultPart(r.callId, r.result));
    let kept: { step: StoredStep; labels: Labels } | null = null;
    ctx.commit((t) => {
      input.take(t);
      for (const r of resumed) r.told(t);
      input.look();
      const now = { at: this.#deps.clock.now(), run: ctx.run.id };
      const news = joined(input.input, this.#steered.splice(0));
      const added = withVolatile(news, input.volatile).map((e) => ({ ...e, ...now }));
      this.#deps.labels.add(t, ctx.run.threadId, labelsOf(added), stepId);
      const labels = this.#deps.labels.read(ctx.run.threadId).labels;
      const step: StoredStep = {
        v: 2,
        sessionId: spec.sessionId,
        ref: null,
        input: added.map(bare),
        through: readTo(t, ctx.run.id),
        output: null,
      };
      const first = this.#deps.contexts.blob(step, labels, ctx.run.threadId);
      this.#deps.contexts.swap(t, stepId, first);
      t.prepare('UPDATE steps SET labels = ?, session_id = ? WHERE id = ?').run([
        JSON.stringify(labels),
        spec.sessionId,
        stepId,
      ]);
      kept = { step: { ...step, input: added }, labels };
      this.#history.push(...added);
    });
    if (kept === null) throw new LeaseLost();
    const k = kept as { step: StoredStep; labels: Labels };
    return {
      ctx,
      stepId,
      ticket: null,
      step: k.step,
      labels: k.labels,
      ref,
      ...{ said: '', last: '', curtain: new Curtain() },
      shown: [],
      instead: null,
      usage: null,
      cost: 0,
    };
  }

  /** Reserve the plan turn. A refusal (a limit at 0 cost is still a limit) ends the turn out_of_budget. */
  #reserve(turn: Turn): RuntimeEvent | null {
    const { ctx, ref, stepId } = turn;
    const r = ctx.budget.reserve({
      runId: ctx.run.id,
      stepId,
      attempt: 0,
      amountMicro: 0,
      priceVersion: 0,
      provider: ref.provider,
      model: ref.model,
      ...(ref.profile === undefined ? {} : { profile: ref.profile }),
      requestBytes: 0,
    });
    if (!r.ok)
      return {
        type: 'done',
        reason: 'error',
        error: bodyOf('out_of_budget', `the limit "${r.limit}" is reached`, { limit: r.limit }),
      };
    turn.ticket = r.id;
    return null;
  }

  async *#drain(turn: Turn, signal: AbortSignal): AsyncGenerator<RuntimeEvent> {
    const queue = this.#queue;
    let toolRan = false;
    for await (const e of queue.drain()) {
      // A call that waits for the owner came first, and the leg ends when the run goes on.
      if (e.type === 'done' && this.#legOver !== null) break;
      if (e.type === 'text') {
        turn.said += e.text;
        turn.last += e.text;
        yield* turn.curtain.pass(e);
        continue;
      }
      if (e.type === 'tool') {
        // Words before a call are no last word on the order.
        toolRan = true;
        yield* turn.curtain.lift();
        [turn.last, turn.curtain] = ['', new Curtain()];
      }
      if (e.type === 'usage') {
        turn.usage = e.usage;
        turn.cost = e.costMicro;
      }
      if (e.type === 'done' || e.type === 'waiting') {
        yield* this.#withdrawn(turn);
        // Before a clean finish, ask the executor whether a call still waits for the owner, as the native lane does at
        // the end of a turn (LN-13): if the owner wrote while a yes was still awaited, the action stays open and the
        // run waits for the yes again rather than ending and withdrawing it.
        if (e.type === 'done' && e.reason === 'end') {
          const waiting = await this.#endingWaits(turn);
          if (waiting !== null) {
            this.#close(turn, 'done', 'tool_calls');
            // The model answered, so any lost-sign-in card is cleared even though the turn now waits for the owner.
            this.#settleSignIn(turn, false);
            yield* turn.curtain.lift();
            if (turn.said.trim() !== '') yield { type: 'answer', ref: turn.ref };
            yield waiting;
            return;
          }
          const by = this.#turnsDown(turn);
          if (by !== null) {
            yield* this.#judged(turn, by, signal);
            return;
          }
        }
        // A clean finish with neither words nor a tool call is an empty answer, not a success: fail it as native
        // does (N7). A turn that used a tool did work, so it is not empty even when it added no closing words.
        if (e.type === 'done' && e.reason === 'end' && turn.said.trim() === '' && !toolRan) {
          this.#close(turn, 'failed', null);
          yield this.#emptyAnswer();
          return;
        }
        const errored = e.type === 'done' && e.reason === 'error';
        if (e.type === 'waiting' || e.reason === 'end') yield* turn.curtain.lift();
        else yield* this.#withoutBeginning(turn);
        const status: 'done' | 'failed' = errored ? 'failed' : 'done';
        // The reason follows the native lane: end on a clean finish, tool_calls when the owner is awaited, none on a stop.
        const reason: EndReason | null =
          e.type === 'waiting' ? 'tool_calls' : e.type === 'done' && e.reason === 'end' ? 'end' : null;
        this.#close(turn, status, reason);
        // Put up or clear the owner's sign-in card (LN-7): a lost sign-in raises one, any other good answer clears it.
        if (
          e.type === 'done' &&
          e.reason === 'error' &&
          e.error?.code === 'provider_auth' &&
          e.error.details?.['ownText'] !== true
        )
          this.#settleSignIn(turn, true);
        else if (!errored) this.#settleSignIn(turn, false);
        // The present answer is complete and kept (rule from native #answered): announce it when it held text.
        if (!errored && turn.said.trim() !== '') yield { type: 'answer', ref: turn.ref };
        yield e;
        return;
      }
      yield e;
    }
    yield* this.#withdrawn(turn);
    // The stream ended with no terminal frame while a tool waited for the owner: the child was force-closed after the
    // grace window (LN-18, ruling 7). End as waiting, not failed, so the approval card stands and the run waits for the
    // owner — rather than failing the turn and withdrawing the card.
    if (this.#pendingWait !== null) {
      yield* turn.curtain.lift();
      this.#close(turn, 'done', 'tool_calls');
      this.#settleSignIn(turn, false);
      if (turn.said.trim() !== '') yield { type: 'answer', ref: turn.ref };
      yield this.#terminal(null);
      return;
    }
    if (this.#legOver !== null) {
      yield* turn.curtain.lift();
      this.#close(turn, 'done', 'tool_calls');
      if (turn.said.trim() !== '') yield { type: 'answer', ref: turn.ref };
      throw this.#legOver;
    }
    yield* this.#withoutBeginning(turn);
    // A stop is an interruption; anything else is a broken turn, never a success — no result frame means the answer
    // did not complete (N7).
    if (this.#cancelled) {
      this.#close(turn, 'done', null);
      if (turn.said.trim() !== '') yield { type: 'answer', ref: turn.ref };
      yield { type: 'done', reason: 'interrupted' };
      return;
    }
    this.#close(turn, 'failed', null);
    yield {
      type: 'done',
      reason: 'error',
      error: bodyOf('provider_error', 'the answer did not complete', { reason: 'no_result' }),
    };
  }

  // -- An answer that may turn the order down (L42e, rules 43 and 44)

  /** What broke off while its words may still have been the beginning of a refusal is shown and kept by nobody. */
  *#withoutBeginning(turn: Turn): Generator<RuntimeEvent> {
    if (!turn.curtain.isDown()) return;
    turn.said = '';
    yield { type: 'restart' };
  }

  /**
   * What was said in a turn that broke the lockdown goes from the screen, and no message and no step keeps it: nobody
   * knows what it was made of. However the turn ended, the program is looked at before that is decided.
   */
  *#withdrawn(turn: Turn): Generator<RuntimeEvent> {
    this.#session?.cutOff?.();
    if (!this.#hasBroken()) return;
    [turn.said, turn.last, turn.curtain] = ['', '', new Curtain()];
    yield { type: 'restart' };
  }
  #hasBroken(): boolean {
    return this.#toollistBroken || this.#bypass !== null;
  }

  /** What the model said to the order in the end, as the native lane has it in a step of its own. */
  #lastWords(turn: Turn): Entry | null {
    if (turn.last.trim() === '') return null;
    return { role: 'assistant', parts: [textPart('bot', turn.last, turn.labels)] };
  }
  /** All that the model read and did up to those words. */
  #read(turn: Turn): Entry[] {
    const work = this.#toolParts;
    const own: Entry[] = work.length === 0 ? [] : [{ role: 'assistant', parts: work, run: turn.ctx.run.id }];
    return [...this.#history, ...own];
  }
  #turnsDown(turn: Turn): DeclinedBy | null {
    const read = this.#read(turn);
    const { done } = doneSince(read, (c) => this.#here().spec.tools.reads(c));
    const reason = this.#isRefused ? 'refused' : 'end';
    return turnsDown(this.#lastWords(turn), reason, { order: wishIn(read), done });
  }

  /**
   * Has it judged like an answer of the native lane. When it turns the order down, the turn ends with that as its error:
   * the worker goes on with the same run on the native lane, which reads from the rows what was found and asks the next
   * model or nobody. The work done in the turn stays in its step, and the program, which remembers the refusal, ends with
   * the lane.
   */
  async *#judged(turn: Turn, by: DeclinedBy, signal: AbortSignal): AsyncGenerator<RuntimeEvent> {
    const [output, history] = [this.#lastWords(turn), this.#read(turn)];
    const shows: RuntimeEvent[] = turn.curtain.lift();
    if (by === 'provider') {
      const at = this.#textIndex;
      if (turn.said !== '') shows.push({ type: 'text', index: at, text: '', done: true });
      shows.push({ type: 'text', index: at + 1, text: REFUSED, done: true });
      turn.said = [turn.said, REFUSED].filter((s) => s.trim() !== '').join('\n\n');
    }
    this.#clearIdle();
    const held = this.#close(turn, 'done', by === 'provider' ? 'refused' : 'end', { by, shows });
    if (held === null) throw new LeaseLost();
    const ctx = { ...turn.ctx, signal };
    const it = yield* this.#deps.judging.look({ ctx, held, ref: turn.ref, output, history });
    if (it === 'interrupted') {
      yield { type: 'done', reason: 'interrupted' };
      return;
    }
    // The model has answered, whatever it said.
    this.#settleSignIn(turn, false);
    if (it === 'stands') {
      this.#tellOf(
        turn,
        this.#deps.redactor.redact(turn.said, 'store', { thread: turn.ctx.run.threadId }).text,
      );
      yield { type: 'answer', ref: turn.ref };
      yield { type: 'done', reason: 'end' };
      return;
    }
    yield { type: 'done', reason: 'error', error: turnedDown([turn.ref]) };
  }

  /**
   * At the end of a turn, ask the executor for calls that still wait for the owner (`resume({ ending: true })`, as
   * `native.ts` does), record what became of resolved ones, and return a waiting terminal when one still waits — so an
   * approval the model left open is not withdrawn by the turn ending (LN-13). Null when nothing still waits.
   */
  async #endingWaits(turn: Turn): Promise<Terminal | null> {
    const { spec } = this.#here();
    const resumed = await spec.tools.resume(turn.ctx, { ending: true });
    if (resumed.length === 0) return null;
    turn.ctx.commit((t) => {
      for (const r of resumed) r.told(t);
    });
    for (const r of resumed)
      if (r.result.wait === undefined) this.#toolParts.push(resultPart(r.callId, r.result));
    const still = resumed.map((r) => r.result).find((r) => r.wait !== undefined);
    if (still?.wait === undefined) return null;
    return {
      type: 'waiting',
      needs: still.wait.needs,
      stepId: still.stepId,
      ref: refOf(still.stepId, still.wait),
      expiresAt: still.wait.expiresAt,
    };
  }

  /** The terminal for a turn that ended cleanly but said nothing (parity with native's empty-answer failure). */
  #emptyAnswer(): Terminal {
    return {
      type: 'done',
      reason: 'error',
      error: finalBody('the answer was empty', { reason: 'empty_answer' }),
    };
  }

  /** Settle the budget and store the step's answer, so a crash changes nothing of what follows from it. */
  /**
   * Rewrite the open step's output to the tool calls recorded so far (LN-8), so a crash mid-turn leaves them on disk.
   * No words and no `ref` yet: the turn has not answered. Best-effort; a lost lease is swallowed, as the turn then ends.
   */
  #persistProgress(turn: Turn): void {
    if (this.#toolParts.length === 0) return;
    const labels = this.#deps.labels.read(turn.ctx.run.threadId).labels;
    const output: Entry = {
      role: 'assistant',
      parts: this.#toolParts,
      at: this.#deps.clock.now(),
      run: turn.ctx.run.id,
    };
    const next: StoredStep = { ...turn.step, input: turn.step.input.map(bare), output };
    const blob = this.#deps.contexts.blob(next, labels, turn.ctx.run.threadId);
    try {
      turn.ctx.commit((t) => this.#deps.contexts.swap(t, turn.stepId, blob));
    } catch (e) {
      if (!(e instanceof LeaseLost)) throw e;
    }
  }

  /**
   * Resolve the plan-leave turn once, wherever the turn ends (R-637 point 11): used once its prompt was marked as sent
   * (point 6), given back when nothing left (point 9's live counterpart). Idempotent — a kill before it runs leaves the
   * row held, which the start sweep settles by the same rule. Called from `#close` and from the turn's `finally`, so a
   * throw on any path still settles or returns the reservation.
   */
  #resolvePlanTurn(): void {
    if (this.#planTurn === null) return;
    if (this.#planSent) this.#deps.planLeaves?.settle(this.#planTurn.id);
    else this.#deps.planLeaves?.release(this.#planTurn.id);
    this.#planTurn = null;
  }

  #close(
    turn: Turn,
    status: 'done' | 'failed',
    reason: EndReason | null,
    hold?: Pick<Held, 'by' | 'shows'>,
  ): Held | null {
    this.#current = null;
    // A kill before endStep commits must leave the marked reservation for the recovery sweep.
    const marked = this.#planSent ? this.#planTurn : null;
    if (marked === null) this.#resolvePlanTurn();
    else if (hold === undefined) this.#planTurn = null;
    const { ctx, stepId } = turn;
    let settlement: { ticket: string; usage: NewUsage | null } | undefined;
    if (turn.ticket !== null) {
      const usage: NewUsage | null =
        turn.usage === null
          ? null
          : {
              provider: turn.ref.provider,
              model: turn.ref.model,
              input: turn.usage.input,
              cachedRead: turn.usage.cachedRead,
              cacheWrite: turn.usage.cacheWrite,
              output: turn.usage.output,
              units: { plan_turn: 1 },
              requestBytes: 0,
              costMicro: 0, // owner-zero: an included plan turn is not billed (R-117e)
              estimated: true,
            };
      if (marked === null) ctx.budget.settle(turn.ticket, usage);
      else settlement = { ticket: turn.ticket, usage };
      turn.ticket = null;
    }
    // Read labels afresh: a tool step inside this turn may have widened them (parity with answer.ts close).
    const labels = this.#deps.labels.read(ctx.run.threadId).labels;
    // The turn's record is its tool calls and results (N3) followed by the assistant's words. A failed turn keeps its
    // tool parts too: a tool that already ran this turn (an approved send before a limit) is finished work, and the
    // next model must read it as done, not run it again (LN-29). Only the assistant's words are dropped on failure,
    // since there was no answer. A turn that only waited keeps its calls, so a later session is told the tool ran.
    const toolParts = this.#toolParts;
    // Store redaction on the answer text before it is recorded (BR8-3), on the whole accumulated string so a secret
    // split across two deltas is still caught. The tool-call arguments were cleaned as each tool finished.
    const said = this.#deps.redactor.redact(turn.said, 'store', { thread: ctx.run.threadId }).text;
    const words = status === 'done' && said.trim() !== '' ? [textPart('bot', said, labels)] : [];
    const [at, run] = [this.#deps.clock.now(), ctx.run.id];
    const entryOf = (parts: Part[]): Entry | null =>
      parts.length > 0 ? { role: 'assistant', parts, at, run } : null;
    // ref is set only when the model truly finished a turn (end or tool_calls); a bare stop leaves it null, as native does.
    const answered = status === 'done' && reason !== null;
    const step: StoredStep = { ...turn.step, input: turn.step.input.map(bare) };
    const output = entryOf([...toolParts, ...words]);
    const whole = {
      ...(answered ? { ref: turn.ref } : {}),
      ...{ output, ...(reason === null ? {} : { reason }) },
    };
    // Until it is judged it reads as unanswered, with the work that was done.
    const open: StoredStep = { ...step, output: entryOf(toolParts) };
    const next = hold === undefined ? { ...step, ...whole } : open;
    const blob = this.#deps.contexts.blob(next, labels, ctx.run.threadId);
    try {
      ctx.endStep(stepId, { status, ...(settlement === undefined ? {} : { settlement }) }, (t) => {
        this.#deps.contexts.swap(t, stepId, blob);
        if (marked !== null && hold === undefined) this.#deps.planLeaves?.settleIn(t, marked.id);
      });
    } catch (e) {
      if (e instanceof LeaseLost) return null;
      // A failed answer write rolls its whole transaction back. Close the step as failed with
      // the actual counts, under the same lease. If storage itself is down, run-end or recovery
      // can still settle the outstanding mark without sending the prompt again.
      if (marked !== null && settlement !== undefined) {
        ctx.endStep(stepId, { status: 'failed', settlement }, (t) =>
          this.#deps.planLeaves?.settleIn(t, marked.id),
        );
        this.#planTurn = null;
      }
      // The vendor has already seen this prompt. A local commit failure is not a retryable outage.
      this.#deps.log.error(`${this.#log}.save_answer`, e, { run, step: stepId });
      throw new XinuError('tool_failed', 'The answer could not be saved.', { reason: 'answer_not_saved' });
    }
    // One that waits has not answered, and who goes on is a new child, which has to see them itself. What may be a
    // refusal says nothing of them until it was judged.
    if (output !== null && reason !== 'tool_calls' && hold === undefined) this.#tellOf(turn, said);
    if (output !== null) this.#history.push(output);
    if (this.#identity !== null) this.#identity = { ...this.#identity, lastStepTold: stepId };
    const spent = this.#spend.turn({ totalCostUsd: this.#turnTotalCostUsd ?? 0 });
    this.#deps.log.info(`${this.#log}.answer`, {
      run: ctx.run.id,
      step: stepId,
      provider: turn.ref.provider,
      model: turn.ref.model,
      status,
      estimatedMicro: spent.estimatedMicro,
    });
    if (hold === undefined) return null;
    const held = heldStep(this.#deps, ctx, { ...hold, stepId, blob: blob.sha256, step: open, whole });
    if (marked === null) return held;
    // A possible refusal still reads as unanswered. Keep the durable send mark until its verdict is kept.
    const finish =
      (also?: (t: Tx) => void) =>
      (t: Tx): void => {
        also?.(t);
        this.#deps.planLeaves?.settleIn(t, marked.id);
      };
    return {
      ...held,
      keep: (also) => held.keep(finish(also)),
      drop: (verdict, also) => held.drop(verdict, finish(also)),
    };
  }

  /** What the model said is kept with the pictures that it has seen. */
  #tellOf(turn: Turn, text: string): void {
    for (const blob of turn.shown)
      this.#deps.pictures()?.described(blob, placeOf(turn.ctx), { state: 'shown', text, by: turn.ref });
  }

  /** Has other models look at new pictures, where the owner chose one for them or the plan's model sees none. */
  async #readByOthers(asked: readonly Entry[], ctx: RunContext, signal: AbortSignal): Promise<ReadForPlan> {
    const pictures = this.#deps.pictures();
    if (pictures === null) return { passed: null, told: new Set() };
    const { labels } = this.#deps.labels.read(ctx.run.threadId);
    const answering = this.#here2ref();
    return readForPlan(
      { pictures, look: this.#deps.look },
      {
        ...{ ctx, sessionId: this.#here().spec.sessionId, place: placeOf(ctx), entries: asked, signal },
        ...{ answering, sees: this.#deps.sees(answering), isAlone: this.#here().spec.isAlone === true },
        policy: contextPolicy(unionLabels(labels, labelsOf(asked)), ctx.run.space),
        astray: this.#astray,
      },
    );
  }

  /** What the owner attached may be nothing for this provider, which was admitted before it was known. */
  async #picturesOf(
    turn: Turn,
    asked: readonly Entry[],
    told: ReadonlySet<string>,
    signal: AbortSignal,
  ): Promise<Map<string, PlanPicture>> {
    const { log } = this.#deps;
    const pictures = this.#deps.pictures();
    const { ctx } = turn;
    if (pictures === null || !admit(this.#factsFor(ctx), this.#deps.admit).ok) return new Map();
    const all = picturesIn(asked);
    if (this.#deps.sees(turn.ref)) return picturesFor({ pictures, log }, all, placeOf(ctx), signal);
    // One that came while the others were looked at stands there as its words, and `look` looks at it.
    for (const { blob } of all)
      if (!told.has(blob)) pictures.described(blob, placeOf(ctx), { state: 'words' });
    return new Map();
  }

  /** What is known of a picture in this conversation, which stands for it wherever it is not shown. */
  readonly #noteOf = (blob: string): string | undefined => {
    const { log, redactor, pictures } = this.#deps;
    return noteReader({ log: () => log, redactor: () => redactor, pictures })(
      blob,
      this.#here().spec.threadId,
    );
  };

  /** Entries with the note of each picture that is not shown. */
  #noted(entries: readonly Entry[], isShown: (blob: string) => boolean): Entry[] {
    return readAs(entries, isShown, this.#deps.pictures() === null ? null : this.#noteOf);
  }
}
const placeOf = ({ run }: RunContext): PicturePlace => ({
  ...{ threadId: run.threadId, space: run.space, runId: run.id },
});
