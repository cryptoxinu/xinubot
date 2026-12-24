import type { DeviceKind, Json, JsonObject, MessageBlock, OwnerBody } from '@xinu/proto';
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
}
export interface Redactor {
  redact(text: string, place: RedactPlace): { text: string; hits: RedactHit[]; edits: RedactEdit[] };
  redactJson(v: Json, place: RedactPlace): { value: Json; hits: RedactHit[] };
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
}

/** The first level of the kill switch (L03), in three parts so that it commits with the operation that asked for it. */
export interface PauseSwitch {
  /** Before the transaction of a pause: from here on nothing goes out. */
  begin(): void;
  /** In the caller's transaction: the switch, the audit row and the event. Nothing when the switch stands so already. */
  write(t: Tx, on: boolean, by: string): void;
  /**
   * After the commit, after each repeat and after a transaction that failed. It reads the switch as it is committed, and
   * makes the barrier and what runs follow it: a repeat may be older than the last change.
   */
  after(): Promise<void>;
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
