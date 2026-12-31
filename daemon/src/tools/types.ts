import type {
  CardKind,
  Effect,
  ErrorCode,
  Json,
  JsonObject,
  Labels,
  Needs,
  Origin,
  Receipt,
} from '@xinu/proto';
import type { Action, LookedUp, ResumedBy, RunContext } from '../engine/types.ts';
import type { FeatureId } from '../features/list.ts';
import type { ContentBlock, JSONSchema } from '../models/types.ts';
import type { Clock } from '../ports.ts';
import type { AddressCame } from '../policy/onward.ts';
import type { LabelStore as PolicyLabels, ProposedAction } from '../policy/types.ts';
import type { BlobStore, Tx } from '../store/index.ts';

export type DataFlags = { readsPrivate: boolean; returnsUntrusted: boolean };
/** Decided in code. A function that throws means `external_effect`. */
export type EffectOf = Effect | ((args: unknown, ctx: ToolContext) => Effect);

/** What `Tool.facts` states in code of one call. The executor adds the rest. */
export type ActionFacts = Omit<
  ProposedAction,
  'runId' | 'stepId' | 'actionId' | 'tool' | 'operation' | 'effect'
>;

export interface Operation {
  schema: JSONSchema;
  effect: EffectOf;
  /**
   * The widest that a call of it reaches, for the manifest of full access (R-196). Without it: `own` for what only reads
   * or writes in here, else `others`. What a single call reaches is stated by `Tool.facts`.
   */
  reach?: 'own' | 'others';
  /**
   * Whether something that the owner has is gone after a call: a file, a row, a cell that is emptied, a text that nothing
   * takes the place of. What only the bot itself has does not count. `by_call`: `Tool.facts` states it of each call. Every
   * operation that is no `read` says it (`pnpm check:manifest`), for a rule against deleting goes by this and by no name.
   */
  deletes?: boolean | 'by_call';
  /** `per_result`: each result states its labels. One that does not gets both flags. */
  labels: DataFlags | 'per_result';
  /** May run in the turn before a compaction. */
  flush?: true;
  timeoutMs?: number;
  /** How long its result may be before it is cut, when its own limits leave more than `MAX_RESULT_CHARS`. */
  maxChars?: number;
  /**
   * Of a read: its result may have `wait`, so it runs alone. Any other read runs beside others, which would have begun
   * before it is known to wait; the executor drops its wait. What is no read runs alone anyway and need not say it.
   */
  waits?: true;
  /** Refused to the model. */
  engineOnly?: true;
  /** Its arguments hold a value for the vault: no digest of them is kept. */
  holdsValue?: true;
  /** Only these are tried again by a transport; never a send (R-102). */
  idempotent?: true;
  /** A local step with real input cannot be repeated after losing its answer. */
  recordInput?: true;
  /** It cannot be done in this build at all: the row of `Tool.notYet` that says why. It is never judged and never run. */
  notYet?: string;
}

/** Why something cannot be done (R-339). */
export interface Unsupported {
  /** Not in this build; forbidden by a rule; the owner has to do one thing first; or every way was tried. */
  kind: 'not_built' | 'not_allowed' | 'needs_you' | 'no_route';
  /** One or two sentences for the owner: what is missing, the rule and who can change it, the one thing, what was tried. */
  what: string;
  /** Of `not_built`: the lane that brings it. */
  lane?: string;
  /** One sentence for the owner: what comes closest and can be done now. */
  nearest?: string;
  /** Of `not_built`: what a bot could make that does it. It is offered once, and only where a bot can build one. */
  build?: 'system' | 'job' | 'skill';
}

export interface Tool {
  name: string;
  description: string;
  load: 'always' | 'deferred';
  /** False: in this build it can do nothing yet, so no bot is told of it. Settled once every module is wired. */
  isOffered?(): boolean;
  /** The part on trial that it belongs to: while that is off for a bot, it hears nothing of this tool and cannot use it. */
  feature?: FeatureId;
  /** At most 100 characters, written here: the only text of an outside tool in the prefix (R-115). */
  localSummary?: string;
  /** The vendor's own form of this tool, for the providers that have one. */
  vendorTool?: { provider: string; type: string };
  operations: Record<string, Operation>;
  /** A lost view needs a new look before facts can name anything on it. */
  beforeFacts?(op: string, args: unknown, ctx: ToolContext): Promise<ToolResult | null>;
  /** Acquire a resource before dispatch, while a temporary shortage can still park the call safely. */
  ready?(op: string, ctx: ToolContext): Promise<void>;
  run(op: string, args: unknown, ctx: ToolContext): Promise<ToolResult>;
  /**
   * Subject, target, account, risks. A tool without it cannot have an external effect. It throws `CannotDo` for a call that
   * can never be done, with the row of `notYet` that says why.
   */
  facts?(op: string, args: unknown, ctx: ToolContext): Promise<ActionFacts>;
  /**
   * Arguments that only the call itself needs. They go from its step when it has ended, and from the step of the model once
   * its session is over; the payload of an action that a card showed stays, as it is what the owner approved.
   */
  forgets?: readonly string[];
  /** Fields of the target that each look makes anew: they say nothing of what the owner is asked about. */
  varies?: readonly string[];
  /** The field of the target that says which thing it is. A second card for the same thing says what is different. */
  knownBy?: string;
  /** All that this tool may say of what it cannot do, by a name of its own. */
  notYet?: Readonly<Record<string, Unsupported>>;
  /**
   * Just before an allowed action goes out: throws `superseded` when what would be done now is not what was signed. It is
   * then never sent, and what it throws is told to the bot. A place that cannot be reached is no reason to throw, unless
   * what is signed rests on that very look.
   */
  precheck?(op: string, action: Action): Promise<void>;
  /** A read-only check of the outcome. */
  lookup?(op: string, action: Action): Promise<LookedUp>;
  /** `lookup` may say `not_yet` and `unsure`, see `EffectSpec`. */
  comesLate?: true;
  /** Required with `lookup`. Fixed words for the outcome card, e.g. `your mail`. */
  about?: string;
  /** The operations that `lookup` can say something of. Without it: each of them. */
  looksUp?: readonly string[];
  /** The progress line, written by code. */
  summary?(op: string, args: unknown): string;
  /**
   * What the model reads when a wait that this tool asked for has ended: `ref` is the step that waited. Without it the
   * executor tells how the wait ended, with the owner's answer when it was a question.
   */
  resume?(op: string, args: unknown, ctx: ToolContext, end: WaitEnd): Promise<ToolResult>;
}
export interface WaitEnd {
  stepId: string;
  /** Whatever the engine says that it was. A crash ends no wait. */
  by: Exclude<ResumedBy, 'crash'>;
  /** What it waited for, as the tool said it. */
  wait: ToolWait;
  /** Every card that this call has waited for, the one of `wait` as the last. An answer on any other card is not for it. */
  asked: readonly string[];
}

export interface ToolContext {
  runId: string;
  stepId: string;
  threadId: string;
  bot: string;
  space: string;
  attended: boolean;
  /** Ends what is on its way. In an external effect it leaves a request that is out two seconds after a stop. */
  signal: AbortSignal;
  /**
   * Fires as soon as the owner stops the run, pauses, or the daemon ends. A tool looks at it right before each step
   * outside, the first one too, so that nothing new begins in those two seconds (`requireGoing`, which looks at `signal` too).
   */
  stopping: AbortSignal;
  clock: Clock;
  cards: BotCards;
  blobs: BlobStore;
  /** Only set when policy judged the call as taking something away. */
  judgedDeletion?: true;
  /** The id of the action, in an external effect only. */
  key?: string;
  /**
   * Of an action that was allowed one by one: every external effect, and any other that the owner was asked about. A tool
   * acts on these, and works out nothing of them again.
   */
  approved?: { target: JsonObject; payload: Uint8Array };
  progress(line: string): void;
  /**
   * Writes together with the result that tells of it: after a crash both are there or neither is. `run` returns what this
   * gives back, unchanged. At most once a call; a result with `wait` is noted as the wait.
   */
  commit(fn: (t: Tx) => ToolResult): ToolResult;
}

/** What an answer on a card ends. */
type OnCard = 'question' | 'challenge' | 'unlock';
export type ToolWait =
  | {
      needs: Exclude<Needs, OnCard | 'draft_review' | 'sign_in' | 'limit' | 'owner_takeover'>;
      expiresAt: number;
    }
  | { needs: 'owner_takeover'; retry?: 'mac_work'; expiresAt: number }
  | { needs: 'limit'; shown?: 'mac_room'; expiresAt: number }
  /**
   * `card`: the one whose answer ends it, and no other card of the run does. `shown`: a digest of what a question was
   * about, for a tool that acts on the answer only while that still holds.
   */
  | { needs: OnCard; card: string; shown?: string; expiresAt: number }
  | { needs: 'sign_in'; card: string; accountId?: never; expiresAt: number }
  /** A lookup can wait on several places at once. Any one of their cards ends this wait. */
  | {
      needs: 'sign_in' | 'challenge';
      cards: readonly string[];
      card?: never;
      accountId?: never;
      expiresAt: number;
    }
  /**
   * With an account the run goes on when that works again, whichever card or device brought it back. `binding`: whose
   * account it was, for a tool that must not go on with that of somebody else.
   */
  | { needs: 'sign_in'; card?: never; accountId: string; binding?: number; expiresAt: number }
  | { needs: 'draft_review'; draftId: string; expiresAt: number };

export interface ToolResult {
  content: ContentBlock[];
  origin: Origin;
  /** Required for `per_result`; otherwise they can only add. */
  labels?: Labels;
  isError?: boolean;
  /**
   * Of an external effect. An error without a receipt counts as unknown and ends the run, so a tool that has proof that
   * nothing happened says so: with `applied: false`, or by throwing `EffectNotApplied` when it has no words for it.
   */
  receipt?: Receipt;
  /** Of an error: it is proved that nothing was done. */
  applied?: false;
  wait?: ToolWait;
  /**
   * The owner has read all that there is to say, in a line of code, and the call has done all that they asked for. When each
   * call of an answer says so, the turn ends with no further request.
   */
  ends?: true;
  /**
   * It could not be done, and nothing was: the row of `Tool.notYet` that says why. The executor puts the words of the row
   * in the place of `content`, so neither the model nor an argument has a part in them.
   */
  notYet?: string;
  /**
   * Every way that there is was tried and none led there: the row of `Tool.notYet`, of the kind `no_route`, that says so.
   * `content` tells what was tried and stays; the executor adds the words of the row.
   */
  noRoute?: string;
  /**
   * What came of each address that the call opened, where the tool says so. One that can still be read another way is left
   * out.
   */
  reached?: AddressCame[];
  /** The digests of stored files that `content` names in words. The step keeps them, as it does each picture in it. */
  files?: string[];
}

/** The cards that a tool may make, in its own thread. A kind of the engine is refused (`bot-cards.ts`). */
export interface BotCards {
  /**
   * `also`: what the content of the card brings with it, beside what the conversation has read. A call that goes on once
   * more after a crash gets the card that it had made there, when that says the same.
   */
  create(kind: CardKind, body: CardBody, also?: Labels): string;
  /** `elsewhere`: the caller has seen to it that a card of another conversation is this bot's to change. */
  update(id: string, body: CardBody, also?: Labels, o?: { elsewhere: boolean }): void;
}
/** A body, or what makes one inside the transaction of the card, together with rows of its own. */
export type CardBody = Json | ((t: Tx, labels: Labels) => MadeBody);
export interface MadeBody {
  body: Json;
  /** The body in words, made by code, for an app that does not know the kind yet. */
  fallback?: string;
  /** After the row of the card. When it throws, neither is there. */
  then?(cardId: string): void;
}

export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
}
/** A result with what a runtime needs to know of its step. */
export interface Called extends ToolResult {
  stepId: string;
  /** Set when the tool did not run or failed: `policy_blocked`, `invalid_argument`, `timeout` and so on. */
  code?: ErrorCode;
  /** With the code `unsupported`, or beside what was tried when no way was left. From the table of the tool. */
  unsupported?: Unsupported;
}
export interface Resumed {
  callId: string;
  result: Called;
  /** The model has read "still waiting" as the result of this call, so it is told of the end in a message. */
  late: boolean;
  /** Call it in the transaction that keeps what the model is told. */
  told(t: Tx): void;
}
/**
 * The only caller of `Tool.run`, for every runtime. It keeps the order itself: calls that a runtime makes at once are
 * started in the order they were made, at most four reads side by side and everything else alone. It throws only
 * `LeaseLost` and `LegEnded`; whatever else goes wrong is a result that the model can read. A result with `wait` ends the turn.
 */
export interface ToolExecutor {
  call(c: ToolCall, ctx: RunContext): Promise<Called>;
  /**
   * What became of the calls that this run left waiting, oldest first. A runtime asks at the start of each turn, and
   * with `ending` before it ends one: then a call that still waits is given too, and the turn waits for it.
   */
  resume(ctx: RunContext, o?: { ending: true }): Promise<Resumed[]>;
  /** The progress line of a call, written by code and without any of its arguments' text. */
  describe(c: Pick<ToolCall, 'name' | 'args'>): string;
  /** Whether a call only looks at something, whatever its arguments are. */
  reads(c: Pick<ToolCall, 'name' | 'args'>): boolean;
}

export type FoundTool = {
  name: string;
  operation: string;
  description: string;
  parameters: JSONSchema;
  /** The words of a server added by address or by a plug-in. */
  vendorText: boolean;
};
/** Tools that are looked up when they are asked for. */
export interface DeferredSource {
  /** The names it answers for, as `mcp:*`. */
  pattern: string;
  search(q: string, ctx: ToolContext): Promise<FoundTool[]>;
  resolve(name: string, ctx: ToolContext): Promise<Tool | null>;
  /** The longest that an effect of any of them may take. The operation of a tool says how long it may itself. */
  timeoutMs?: number;
  /**
   * Just before an allowed action goes out: throws `superseded` when what would be done now is not what was signed. It
   * is then never sent. A place that cannot be reached is no reason to throw.
   */
  precheck?(a: Action): Promise<void>;
}
/** In `wire` only, through `Host.extend('toolRegistry', …)`. */
export interface ToolRegistry {
  register(t: Tool): void;
  addSource(s: DeferredSource): void;
  /** The tools of our own, those of the sources left out. */
  all(): Tool[];
}

/** What the agent loop needs of the labels beside what the policy engine reads (`policy/types.ts`). */
export interface LabelStore extends PolicyLabels {
  /** Adds what marks another thread, each label with the step that set it there. For a child, of its parent's. */
  inherit(t: Tx, threadId: string, from: string): void;
}
