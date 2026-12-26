import { usesOf } from '../policy/mandates/counts.ts';
import type { Tx } from '../store/index.ts';
import type { Engine } from './engine.ts';
import { isBlanked, readAction } from './rows.ts';
import type { ActionPurge } from './types.ts';

/** Takes the content of an action and leaves what still stops a second send (R-113). */
export class Purges implements ActionPurge {
  readonly #e: Engine;

  constructor(e: Engine) {
    this.#e = e;
  }

  blank(t: Tx, actionId: string, tombstoneId: string, o?: { digest: true }): { unresolved: boolean } {
    const a = readAction(t, actionId);
    const unresolved = a.state === 'dispatched' || a.state === 'unconfirmed';
    if (isBlanked(a)) return { unresolved };
    if (a.state === 'proposed' || a.state === 'approved') this.#e.states.supersede(t, actionId, 'purged');
    const marker = JSON.stringify({ purged: tombstoneId });
    // It still counts for each person whom it reached, under the term that allowed it (R-156).
    const uses = usesOf(a.target as Record<string, never>, a.facts);
    const facts = JSON.stringify({
      purged: tombstoneId,
      ...(uses === 1 ? {} : { uses }),
      ...(a.facts.bare === undefined ? {} : { bare: a.facts.bare }),
    });
    t.prepare(
      `UPDATE actions SET target = ?, facts = ?, payload_blob = ?, receipt = CASE WHEN receipt IS NULL THEN NULL ELSE ? END
       WHERE id = ?`,
    ).run([marker, facts, `purged:${tombstoneId}`, marker, actionId]);
    if (o?.digest === true)
      t.prepare('UPDATE actions SET digest = ? WHERE id = ?').run([`purged:${tombstoneId}`, actionId]);
    this.#e.blobs.dropRef(t, a.payloadBlob);
    return { unresolved };
  }
}
