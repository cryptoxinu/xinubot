import type { ErrorCode, Json, JsonObject } from '@xinu/proto';
import type { Lost } from './errors.ts';

export type JSONSchema = JsonObject;
export type Wire = 'anthropic' | 'openai' | 'google' | 'openai_compatible';
export type DataClass = 'public' | 'personal' | 'work' | 'restricted';

/** From least to most thought. A model has some of them; `ModelInfo.efforts` says which. */
export const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

/** `profile` is the id of an `accounts` row of kind `provider`; missing means the provider's first enabled one. */
export interface ModelRef {
  provider: string;
  model: string;
  profile?: string;
}

/** The settings of a provider's sign-in: `config.provider` of an `accounts` row. No secret is in it. */
export interface ConfiguredProvider {
  slug: string;
  wire: Wire;
  baseUrl?: string;
  /**
   * In place of an address: the whole path of a compatible local model or an Anthropic proxy serving /v1.
   * The socket and its folder belong to the account of this installation, and nobody else gets in. A
   * server that can only listen on a port, as Ollama and LM Studio do, has an address and gets public data only.
   */
  socket?: string;
  auth?: 'api_key' | 'none';
  keyName?: string;
  models?: ConfiguredModel[];
  /** A name of the owner's for the limit that this sign-in draws on. Two with one name share it. */
  allowance?: string;
}
/**
 * The same for the owner's plan at a vendor, which only the vendor's own program uses. It holds no key, no token and no
 * path to a login: that program has its sign-in, and nothing here reads it.
 */
export interface ConfiguredPlan {
  slug: string;
  kind: 'plan_login';
  runtime: PlanRuntime;
  models: ConfiguredModel[];
  allowance?: string;
}
/** The programs of vendors that this daemon can drive on the owner's plan. */
export const PLAN_RUNTIMES = ['claude', 'codex', 'antigravity'] as const;
export type PlanRuntime = (typeof PLAN_RUNTIMES)[number];
export interface ConfiguredModel {
  id: string;
  contextTokens: number;
  maxOutputTokens: number;
  capabilities: Capability[];
  efforts?: Effort[];
}

export type Capability = 'images' | 'cache' | 'native_search' | 'reasoning';
/** Every model that is offered does text, tool calls and streaming. */
export interface ModelInfo {
  provider: string;
  model: string;
  contextTokens: number;
  maxOutputTokens: number;
  capabilities: Capability[];
  priced: boolean;
  /** The levels of effort that the model really has, in rising order. Empty without `reasoning`. */
  efforts: Effort[];
  /** Which of these numbers nobody has told: they are our own cautious ones. */
  assumed?: ('contextTokens' | 'maxOutputTokens')[];
  /** The vendor has refused it to the plan of this sign-in. */
  notInPlan?: true;
}
export interface ModelEntry extends ModelInfo {
  verified: boolean;
  cache?: { kind: 'explicit' | 'automatic'; maxMarks: number; minTokens: number };
  /** The provider can hold an answer to a schema by itself. */
  structured: boolean;
  /** It makes pictures, and is asked for nothing else. */
  makes?: 'pictures';
}
export type PictureShape = 'square' | 'wide' | 'tall';
/** Why a provider makes no picture: whether the words or the picture were in its way, and its own names for that. */
export interface PictureRefusal {
  stage: 'prompt' | 'picture' | 'unknown';
  /** From the lists on the pages of the vendors. No text of an answer is among them. */
  about: string[];
}
/** A model that the owner can have pictures made with now, by a key of theirs. */
export interface PictureMaker {
  ref: ModelRef;
  /** What the owner calls its vendor, and the model. */
  vendor: string;
  name: string;
  does: ('make' | 'change')[];
  /** What one picture costs as a rule; null while the price is not known. */
  usualMicro: number | null;
}
export interface PictureMakers {
  now(): PictureMaker[];
  /** The vendors whose keys can do it, whether or not there is one. */
  vendors(): string[];
}

export interface ToolSchema {
  name: string;
  description: string;
  parameters: JSONSchema;
  vendorTool?: { provider: string; type: string };
}

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; blob: string; mediaType: string }
  | { type: 'tool_call'; id: string; name: string; args: Json }
  | { type: 'tool_result'; callId: string; content: ContentBlock[]; isError: boolean }
  /** Opaque: sent back unchanged, within one run, to the same endpoint, profile, key and model. */
  | { type: 'provider_state'; provider: string; model: string; data: string };
export interface CanonicalMessage {
  role: 'user' | 'assistant';
  content: ContentBlock[];
  cacheMark?: true;
}
export interface SystemBlock {
  text: string;
  cacheMark?: true;
}

/** Every space that contributed, the highest class, and the label `private` of anything in the context. */
export interface ContextPolicy {
  spaces: string[];
  dataClass: DataClass;
  private: boolean;
  /** A number of the owner's from Apple Health is in it, or something made with one: for models on this host alone (R-642). */
  health: boolean;
}

/** What X's own interface bills, one by one (contracts, section 13.27). */
export type XUnit =
  | 'x_own_read'
  | 'x_read'
  | 'x_user_read'
  | 'x_post_create'
  | 'x_post_create_link'
  | 'x_reply_called'
  | 'x_media'
  | 'x_media_note'
  | 'x_delete';
export type UnitName =
  'search_call' | 'x_post' | 'image' | 'second' | 'call_minute' | 'number_lookup' | XUnit;
/** `input` is fresh input only. */
export interface TokenUsage {
  input: number;
  cachedRead: number;
  cacheWrite: number;
  output: number;
  units: Partial<Record<UnitName, number>>;
  /** Counts that the provider did not state; they stand at 0, and the tokens are in `input`. */
  unreported?: ('cachedRead' | 'cacheWrite')[];
  /** Of a model that makes pictures: how much of `input` and `output` was words. */
  words?: { input: number; output: number };
}

/** What one request cost. */
export interface Bill {
  usage: TokenUsage;
  costMicro: number;
  estimated: boolean;
  /** Set for a refusal at the door, which is taken to cost nothing: what it cost if that is wrong. */
  assumedFreeMicro?: number;
}
/**
 * L05 connects this to the budget of L03, one object for each run. `before` throws `out_of_budget`; `after` runs once for
 * each ticket, also for one that comes after the caller has gone. When `after` throws, the hold stays for the next start
 * to settle, the stream ends with `accounting_failed`, and no request goes out through the same object again.
 */
export interface AttemptGate {
  /** Extra input framing reserved by a caller with a hard external spending limit. */
  frameBytes?: number;
  ratio(ref: ModelRef): number | null;
  before(a: {
    ref: ModelRef;
    attempt: number;
    requestBytes: number;
    worstCaseMicro: number;
    priceVersion: number;
  }): Promise<string>;
  /** Right before each request leaves, when nothing is waited for any more. Throws when it may not go to this one now. */
  leaving?(ref: ModelRef): void;
  after(ticket: string, r: Bill | null): Promise<void>;
}

/** Why an entry of a chain got no request, or no answer. */
export interface Skipped {
  /** With its profile, when there is one. */
  ref: ModelRef;
  /**
   * `limit` is one that would go around the limit of an entry before it (R-148); `left_out` comes from the part that
   * orders the chain; `too_long` is a request that does not fit into the
   * window of this model; `failed` is a request that went wrong; `declined` is one that has turned the order down.
   */
  why:
    | 'policy'
    | 'paused'
    | 'auth'
    | 'cooling'
    | 'quota'
    | 'limit'
    | 'left_out'
    | 'price'
    | 'unsupported'
    | 'too_long'
    | 'model'
    | 'failed'
    | 'declined';
  detail: string;
  /** When it may be asked again. */
  until?: number;
}

export interface ModelRequest {
  /** The conversation that it is of, for what must not go out in it (`Redactor.withhold`). No request goes without. */
  threadId: string;
  chain: ModelRef[];
  /** What this step has left before this request. A limit of one of them is not gone around either (R-148). */
  left?: readonly ModelRef[];
  policy: ContextPolicy;
  tools: ToolSchema[];
  system: SystemBlock[];
  messages: CanonicalMessage[];
  maxOutputTokens: number;
  effort?: Effort;
  cacheTtl: 'short' | 'long';
  output?: JSONSchema;
  /** An answer with fields that `output` does not have is taken too. Whoever asks leaves them out (`onlyAsked`). */
  mayHaveMore?: true;
  attempts: AttemptGate;
  /**
   * Whether the same model is asked once more, now that the connection broke before a byte of the answer came. Asked each
   * time that happens. Without it that is done once, and only when the broken request cost nothing; else the next entry of
   * the chain has its turn. The repeat has a ticket of its own.
   */
  repeatsBroken?: () => boolean;
  /**
   * It is asked for a try-out (R-569), with the sign-ins and by the rules of the owner. What goes wrong with it holds back
   * no request of the real bots and changes nothing that is known of a model; and it moves on past no limit.
   */
  aside?: true;
  /**
   * It is asked for one picture: the only message has the words, and the picture to change where there is one. Only models
   * that make pictures are asked, and nobody is asked again, nor somebody else, after a request that may have been paid.
   */
  picture?: { shape?: PictureShape };
}

export type ModelEvent =
  /** `done` closes the block at this index. */
  | { type: 'text'; index: number; text: string; done: boolean }
  | { type: 'tool_call'; id: string; name: string; args: Json }
  | ({ type: 'usage'; ref: ModelRef } & Bill)
  | { type: 'opaque'; block: ContentBlock }
  /** The file as the provider has made it, with whatever it has put into it. */
  | { type: 'picture'; mediaType: string; bytes: Uint8Array }
  | {
      type: 'stop';
      ref: ModelRef;
      reason: 'end' | 'tool_calls' | 'length' | 'refused';
      /** The entries before this one that did not answer, in order. Missing when it was the first. */
      skipped?: Skipped[];
    }
  | {
      type: 'error';
      ref?: ModelRef;
      code: ErrorCode;
      retryable: boolean;
      hadOutput: boolean;
      detail: string;
      /** When no entry of the chain answered: those that were tried or passed over, in order, then those left out. */
      skipped?: Skipped[];
      /** A request to one of them had left and has no whole answer; of several, the last. */
      lost?: Lost;
      /** Those that got the request, gave no whole answer, and may bill it. None is asked again without the owner. */
      paid?: ModelRef[];
      /** It was asked for a picture and will not make this one. */
      refusal?: PictureRefusal;
    };

export interface ModelClient {
  catalogue(): Promise<ModelInfo[]>;
  stream(req: ModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent>;
}

export interface SecretSource {
  get(name: string): Promise<string>;
}

export interface Cost {
  micro: number;
  priceVersion: number;
  estimated: boolean;
}
/** Both throw `price_unknown`. `cacheTtl` matters where a longer life of the cache costs more. */
export interface Prices {
  worstCase(
    ref: ModelRef,
    u: {
      requestBytes: number;
      ratio: number | null;
      images?: number;
      maxOutputTokens: number;
      units?: TokenUsage['units'];
    },
    cacheTtl?: ModelRequest['cacheTtl'],
  ): Cost;
  exact(ref: ModelRef, u: TokenUsage, cacheTtl?: ModelRequest['cacheTtl']): Cost;
}

export type AllowedChain = (chain: ModelRef[], p: ContextPolicy) => ModelRef[];

/** What the provider last said about its limits, where it says anything. */
export interface QuotaSeen {
  /** Percentage reported by a proxy, separate from metered token and request counts. */
  window?: QuotaCount;
  inputTokens?: QuotaCount;
  outputTokens?: QuotaCount;
  requests?: QuotaCount;
  tokens?: QuotaCount;
  seenAt: number;
}
export interface QuotaCount {
  left: number;
  /** The whole of the limit, where the provider says it. */
  of?: number;
  resetsAt?: number;
  /** Set when the provider named no time of reset: it was so at `seenAt`, and nothing says until when. */
  snapshot?: true;
}
export interface ProfileState {
  provider: string;
  profile: string;
  kind: 'endpoint' | 'plan_login';
  /** One of the operator's Anthropic proxy sign-ins. Still billed by use. */
  claudeProxy?: true;
  /** The program that uses a plan sign-in. */
  runtime?: PlanRuntime;
  /** The name that the owner gave to the limit it draws on. */
  allowance?: string;
  /** The first of these that is true; `cooling` is also said when the vendor as a whole is out. */
  state: 'ok' | 'cooling' | 'quota' | 'sign_in_lost' | 'paused';
  /** When the last hold ends, whatever the state. */
  until?: number;
  /** What that hold is for, and whether its time is a guess of our own. */
  held?: { cause: 'vendor' | 'limit' | 'quota'; isGuess?: true };
  /** Whether a request would be sent there now. True for a sign-in that was refused once, unless something else holds it back: the next good answer ends that. */
  usable: boolean;
  /** Each count is gone once its own time of reset has passed. What a provider said, and no budget. */
  quota?: QuotaSeen;
  /** What is left of the credit that the owner entered for this profile, and how much it was. */
  creditLeftMicro?: number;
  creditMicro?: number;
  /** The same for credit entered for the provider as a whole, which all its profiles use. */
  sharedCreditLeftMicro?: number;
  sharedCreditMicro?: number;
}
export interface ModelHealth {
  component: string;
  /** `outdated`: figures or an entry of the policy that somebody should look at again. */
  state:
    'ok' | 'retired' | 'unverified' | 'outdated' | 'unpriced' | 'quota' | 'sign_in_lost' | 'misconfigured';
  detail: string;
}
/**
 * Gives the entries to try, in order. An entry without a profile may come back as several with one. What the chain does
 * not cover is ignored, and each model of each profile is asked once at most. What it leaves out it may explain.
 */
export type ChainOrder = (
  chain: readonly ModelRef[],
  req: Pick<ModelRequest, 'policy' | 'effort'>,
) => readonly ModelRef[] | { refs: readonly ModelRef[]; skipped: readonly Skipped[] };

/** One way to a model. `skipped` says why a request would pass it over now. */
export interface Choice {
  ref: ModelRef;
  skipped?: Skipped;
}
/** For the part above this one that chooses between profiles (`daemon/src/model-control/`). */
export interface ModelControl {
  profiles(): ProfileState[];
  /** Only on the accounts and usage pages. Never part of choosing or asking a model. */
  refreshProxyUsage?(): Promise<void>;
  /** What one profile offers. Two of one provider can differ. */
  models(profile: string): ModelInfo[];
  /** The program that has to run a turn on this entry, or null for a request of the daemon's own. */
  runtimeOf(ref: ModelRef): PlanRuntime | null;
  /** The chain with its profiles written out: an entry without one stands for each of its provider's, in order. */
  choices(chain: readonly ModelRef[], policy: ContextPolicy): Choice[];
  health(): ModelHealth[];
  /** Runs once for each request, before the first attempt. The policy filter runs after it, on every attempt. */
  orderChain(fn: ChainOrder): void;
}
