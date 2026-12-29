import type { Reader } from '../engine/rows.ts';
import type { CodeRunner } from '../house/describe/code.ts';
import type { Tx } from '../store/index.ts';
import type { Health } from './health.ts';
import type { SystemId } from './rows.ts';

/** What other lanes ask of the systems (L41b, L43, L92h). */
export interface SystemsPort {
  /** The days of the owner on which this version kept a new price. */
  paperDays(r: Reader, id: SystemId, digest: string): number;
  /** Null: there is no such system. */
  health(r: Reader, id: SystemId): Health | null;
  /** In the transaction that removes one. */
  onRemoved(fn: (t: Tx, id: SystemId) => void): void;
  /** Runs a program of a bot that is no system, as shut off as a step is. */
  code: CodeRunner;
}
declare module '../host.ts' {
  interface PortMap {
    systems: SystemsPort;
  }
}
