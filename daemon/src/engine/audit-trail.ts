import type { JsonObject } from '@xinu/proto';
import type { Tx } from '../store/index.ts';
import type { Engine } from './engine.ts';
import { putNotice } from './health.ts';

type Entry = { kind: string; body: JsonObject };

/** What the engine writes to the audit log, and what the owner is told when that fails: one report, one card an outage. */
export class AuditTrail {
  readonly #e: Engine;

  constructor(e: Engine) {
    this.#e = e;
  }

  /** For what may happen only with its entry: a failure is the caller's, who takes everything back. */
  write(t: Tx, entry: Entry): void {
    this.#e.audit.append(t, entry);
    this.#works(t);
  }

  /** For what has happened already, or must happen in any case: it is kept although its entry fails. */
  note(t: Tx, entry: Entry): void {
    try {
      t.savepoint(() => this.write(t, entry));
    } catch (error) {
      this.#e.log.error('engine.audit', error, { kind: entry.kind });
      this.#broken(t);
    }
  }

  /** After a transaction that was taken back because of `write`. */
  failed(): void {
    try {
      this.#e.store.tx((t) => this.#broken(t));
    } catch (error) {
      this.#e.log.error('engine.audit', error);
    }
  }

  #broken(t: Tx): void {
    if (!this.#e.health.isOk('audit')) return;
    this.#e.health.report(t, 'audit', 'critical', 'the record of what was done cannot be written');
    if (openCards(t).length > 0) return;
    putNotice(t, {
      code: 'audit_broken',
      text: 'Xinu Bot cannot write its record of what it does, so it sends and changes nothing outside.',
    });
  }

  /** A log that was found changed (`broken`, L06) stays so, however many entries follow. */
  #works(t: Tx): void {
    if (!this.#e.health.is('audit', 'critical')) return;
    this.#e.health.report(t, 'audit', 'ok');
    for (const id of openCards(t)) t.updateCard(id, { state: 'resolved', resolvedBy: null });
  }
}

const openCards = (t: Tx): string[] =>
  t
    .prepare(
      "SELECT id FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = 'audit_broken'",
    )
    .all()
    .map((r) => String(r['id']));
