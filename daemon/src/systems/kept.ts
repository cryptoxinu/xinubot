import type { Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { stateAccount } from '../scheduler/occurrences.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { automationSlug } from './manifest.ts';
import type { SystemId } from './rows.ts';

/** Beside the state of a step. */
export const KEPT_STREAM = 'state_labels';

/** What stands in all that the steps of a system hand on to each other and to later versions: their states and the book. */
export interface Kept {
  labels: Labels;
  /** Something of the owner's was given to a step that kept something. */
  isTheirs: boolean;
}
const NOTHING: Kept = { labels: NONE, isTheirs: false };
const both = (a: Kept, b: Kept): Kept => ({
  labels: unionLabels(a.labels, b.labels),
  isTheirs: a.isTheirs || b.isTheirs,
});

/** Of all its steps together, for each of them is given what the others have saved. One that is gone counts too. */
export function keptOf(r: Reader, { bot, slug }: SystemId): Kept {
  const start = stateAccount({ bot, slug: automationSlug(slug, '') });
  return (
    r
      .prepare('SELECT account_id, position FROM cursors WHERE account_id GLOB ? AND stream = ?')
      .all([`${start}*`, KEPT_STREAM])
      // `sys-a-b` is a step of `a`, and `sys-a-b-c` one of `a-b`.
      .filter((x) => /^[a-z0-9]+$/.test(String(x['account_id']).slice(start.length)))
      .map((x) => JSON.parse(String(x['position'])) as Kept)
      .reduce(both, NOTHING)
  );
}
/**
 * In the transaction in which a step keeps something. It only ever grows: what a step writes now can come from anything
 * that was kept before.
 */
export function markKept(t: Tx, id: SystemId, step: string, more: Kept, now: number): void {
  t.prepare(
    'INSERT OR REPLACE INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)',
  ).run([
    ...[stateAccount({ bot: id.bot, slug: automationSlug(id.slug, step) }), KEPT_STREAM],
    ...[JSON.stringify(both(keptOf(t, id), more)), now],
  ]);
}
