import type { DeviceKind, Json, JsonObject, MessageBlock, OwnerBody } from '@xinu/proto';
import type { KeptWords } from './redact/kept.ts';
import type { Swap } from './redact/withheld.ts';
import type { Tx } from './store/index.ts';

export interface Clock {
  /** The time of day in milliseconds. It can be set, also backwards. */
  now(): number;
  /** Milliseconds since a moment of this process. For how long something takes: it only goes forward. */
  elapsed(): number;
  setTimer(ms: number, fn: () => void): { cancel(): void };
}

export type RedactPlace = 'store' | 'provider' | 'log';
export type RedactKind = 'private_key' | 'api_key' | 'token' | 'password' | 'card_number' | 'one_time_code';
export interface RedactHit {
  kind: RedactKind;
  count: number;
}
/** Where text changed: `start` and `end` in the old text, `length` of what stands there now. */
export interface RedactEdit {
  start: number;
  end: number;
  length: number;
  /** It has an item in the vault already, and the stand-in of that stands there now. */
  vault?: true;
}
export interface Redactor {
  redact(text: string, place: RedactPlace): { text: string; hits: RedactHit[]; edits: RedactEdit[] };
  redactJson(v: Json, place: RedactPlace): { value: Json; hits: RedactHit[] };
  /** Leaves these words alone in this sentence, since the owner has put them back. The answer takes that back. */
  keep(words: KeptWords): () => void;
  /** Whether this part of a text is such a place. With `thread`, only a sentence of that thread counts. */
  isKept(text: string, at: { start: number; end: number }, thread?: string): boolean;
  /**
   * Puts these stand-ins in the place of these words in all that is redacted, until the answer is called: a value was
   * found while a run still had it in its memory.
   */
  withhold(swaps: readonly Swap[]): () => void;
  /** Any value without such words and otherwise as it is, for what is stored beside the redactor. */
  withoutWithheld<T>(value: T): T;
}

/** Writes an audit row in the caller's transaction. Throws when it cannot, so that the caller's work fails too. */
export interface AuditSink {
  append(t: Tx, e: { kind: string; body: JsonObject }): void;
}

/** Implemented by the run engine (L03). */
export interface EngineControl {
  /** Work may be waiting in this thread. */
  notify(threadId: string): void;
  steer(runId: string, messageId: string): void;
  cancel(runId: string, by: string): void;
  /** The run that this owner message stops, if it does. */
  stopsRun(threadId: string, blocks: MessageBlock[]): string | null;
  /** `expectedBackAt`: when the Mac is expected back, where the pause comes before a planned stop (R-343). */
  pause(by: string, expectedBackAt?: number): Promise<void>;
  resume(by: string): Promise<void>;
}

export interface CallContext {
  deviceId: string;
  kind: DeviceKind;
  epoch: number;
  signed?: OwnerBody;
}

/** Marks a stand-in that only a development build may use as the owner of a port. */
export const STUB = Symbol('stub');
export const isStub = (v: unknown): boolean => typeof v === 'object' && v !== null && STUB in v;
