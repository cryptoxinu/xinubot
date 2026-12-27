import type { Json, JsonObject } from '@xinu/proto';
import type { Transport } from './transport.ts';
import type {
  Effort,
  JSONSchema,
  PictureRefusal,
  PictureShape,
  TokenUsage,
  ToolSchema,
  Wire,
} from './types.ts';

/** A message with its pictures loaded and its provider state opened: only what this very target may see. */
export type WireBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; bytes: Uint8Array; mediaType: string }
  | { type: 'tool_call'; id: string; name: string; args: Json }
  | { type: 'tool_result'; callId: string; name: string; content: WireBlock[]; isError: boolean }
  | { type: 'state'; state: JsonObject };
export interface WireMessage {
  role: 'user' | 'assistant';
  content: WireBlock[];
  mark: boolean;
}
export interface WireCall {
  baseUrl: string;
  /** Null for a server without a key. */
  key: string | null;
  model: string;
  system: { text: string; mark: boolean }[];
  messages: WireMessage[];
  tools: ToolSchema[];
  maxOutputTokens: number;
  effort: Effort | null;
  longCache: boolean;
  /** The provider's own structured output. */
  schema: JSONSchema | null;
  /** It is asked for a picture. */
  picture?: { shape?: PictureShape };
  transport: Transport;
}

/** The provider refused before the first piece of its answer. */
export interface Early {
  category: string | null;
}

export type WireEvent =
  | { type: 'text'; index: number; text: string; done: boolean }
  | { type: 'tool_call'; id: string; name: string; args: Json }
  | { type: 'state'; state: JsonObject }
  | { type: 'picture'; mediaType: string; bytes: Uint8Array }
  /** It makes no such picture. The counts where it gave some. */
  | { type: 'declined'; refusal: PictureRefusal; usage: TokenUsage | null }
  /** An error inside the stream, in the provider's words; they go no further than the classifier. */
  | { type: 'failure'; status: number | null; body: string }
  | {
      type: 'finish';
      reason: 'end' | 'tool_calls' | 'length' | 'refused' | 'broken' | 'bad_shape';
      /** Final counts alone. What an unfinished answer said of itself is null here. */
      usage: TokenUsage | null;
      /** The model is seen to have reasoned: in a piece of it, or in the count. */
      reasoned?: boolean;
      early?: Early;
    };

/** Speaks one wire format. Nothing of the library behind it leaves the folder `adapters/`. */
export interface Adapter {
  stream(call: WireCall): AsyncIterable<WireEvent>;
}
/** `makes`: the one that asks for pictures. */
export type AdapterLoader = (wire: Wire, makes?: 'pictures') => Promise<Adapter>;
