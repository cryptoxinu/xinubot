import type { ErrorCode, Json, JsonObject } from '@xinu/proto';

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
  auth?: 'api_key' | 'none';
  keyName?: string;
  models?: ConfiguredModel[];
}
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
}
export interface ModelEntry extends ModelInfo {
  verified: boolean;
  cache?: { kind: 'explicit' | 'automatic'; maxMarks: number; minTokens: number };
  /** The provider can hold an answer to a schema by itself. */
  structured: boolean;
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
}

export type UnitName = 'search_call' | 'x_post' | 'image' | 'second';
/** `input` is fresh input only. */
export interface TokenUsage {
  input: number;
  cachedRead: number;
  cacheWrite: number;
  output: number;
  units: Partial<Record<UnitName, number>>;
}

/** L05 connects this to the budget of L03. `before` throws `out_of_budget`; `after` runs once for each ticket. */
export interface AttemptGate {
  ratio(ref: ModelRef): number | null;
  before(a: {
    ref: ModelRef;
    attempt: number;
    requestBytes: number;
    worstCaseMicro: number;
    priceVersion: number;
  }): Promise<string>;
  after(
    ticket: string,
    r: { usage: TokenUsage; costMicro: number; estimated: boolean } | null,
  ): Promise<void>;
}

export interface ModelRequest {
  chain: ModelRef[];
  policy: ContextPolicy;
  tools: ToolSchema[];
  system: SystemBlock[];
  messages: CanonicalMessage[];
  maxOutputTokens: number;
  effort?: Effort;
  cacheTtl: 'short' | 'long';
  output?: JSONSchema;
  attempts: AttemptGate;
}

export type ModelEvent =
  /** `done` closes the block at this index. */
  | { type: 'text'; index: number; text: string; done: boolean }
  | { type: 'tool_call'; id: string; name: string; args: Json }
  | { type: 'usage'; ref: ModelRef; usage: TokenUsage; costMicro: number; estimated: boolean }
  | { type: 'opaque'; block: ContentBlock }
  | { type: 'stop'; ref: ModelRef; reason: 'end' | 'tool_calls' | 'length' | 'refused' }
  | {
      type: 'error';
      ref?: ModelRef;
      code: ErrorCode;
      retryable: boolean;
      hadOutput: boolean;
      detail: string;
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
  requestsLeft?: number;
  tokensLeft?: number;
  resetsAt?: number;
  seenAt: number;
}
export interface ProfileState {
  provider: string;
  profile: string;
  /** The first of these that is true; `cooling` is also said when the vendor as a whole is out. */
  state: 'ok' | 'cooling' | 'quota' | 'sign_in_lost' | 'paused';
  until?: number;
  quota?: QuotaSeen;
  /** What is left of the credit that the owner entered for this profile. */
  creditLeftMicro?: number;
}
export interface ModelHealth {
  component: string;
  state: 'ok' | 'retired' | 'unverified' | 'unpriced' | 'quota' | 'sign_in_lost' | 'misconfigured';
  detail: string;
}
/** May put the chain in another order, or leave entries out. An entry that was not in the chain is ignored. */
export type ChainOrder = (chain: ModelRef[], req: Pick<ModelRequest, 'policy' | 'effort'>) => ModelRef[];

/** For the part above this one that chooses between profiles (`daemon/src/model-control/`). */
export interface ModelControl {
  profiles(): ProfileState[];
  health(): ModelHealth[];
  /** Runs once for each request, before the first attempt. The policy filter runs after it, on every attempt. */
  orderChain(fn: ChainOrder): void;
}
