import type { JsonObject } from '@xinu/proto';
import { type AuditSink, STUB } from '../../src/ports.ts';
import type { Tx } from '../../src/store/index.ts';

/** Keeps audit entries in memory. A release build refuses to start with it. */
export class DevAuditSink implements AuditSink {
  readonly [STUB] = true;
  readonly entries: { kind: string; body: JsonObject }[] = [];

  append(_t: Tx, e: { kind: string; body: JsonObject }): void {
    this.entries.push(e);
  }
}
