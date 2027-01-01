import type { CardRecord } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { CodeRunner } from '../house/describe/code.ts';
import type { Tx } from '../store/index.ts';
import type { Health } from './health.ts';
import type { ReadStep } from './read-step.ts';
import type { SystemId } from './rows.ts';

/** What other lanes ask of the systems (L41b, L43, L92h). */
export interface SystemsPort {
  /** The days of the owner on which this version kept a new price. */
  paperDays(r: Reader, id: SystemId, digest: string): number;
  /** Null: there is no such system. */
  health(r: Reader, id: SystemId): Health | null;
  /** In the transaction that removes one. */
  onRemoved(fn: (t: Tx, id: SystemId) => void): void;
  /** One step by hand, for a task of its bot. Nothing of it is kept. */
  readStep: ReadStep;
  /** Runs a program of a bot that is no system, as shut off as a step is. */
  code: CodeRunner;
}
type Form = Extract<CardRecord, { kind: 'secret_form' }>;
/** The forms with which the owner gives a key to a system. */
export interface SystemKeysPort {
  /** The value goes to the helper. It throws when no system waits for it any more. */
  give(cardId: string, value: string): Promise<void>;
  /** In the transaction that closes the form: what waited for the key goes on. */
  given(t: Tx, card: Form): void;
}
declare module '../host.ts' {
  interface PortMap {
    systems: SystemsPort;
    systemKeys: SystemKeysPort;
  }
}
