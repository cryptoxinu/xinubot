import { type Reader, findRun } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import type { Tx } from '../store/index.ts';
import { Registry } from '../registry.ts';
import { isLockOn } from '../unlock/settings.ts';
import type { Case } from './case.ts';

// R-704: what came while the owner's app was closed could be anybody who holds their device. It is read and answered, and
// the first act with weight ends there: nothing is done, and the owner is asked to open the app.

export const CLOSED = 'hold.closed';
/** What the model is told. It says it to whoever asked, who may be the owner on their way into the app. */
export const CLOSED_REFUSAL =
  "the owner's app is closed, so nobody has shown that this request is theirs. It is kept for them, and they are told. Say in one short sentence that it waits until they open the app, and do nothing else for it";

/** What only speaks to the owner, or stays in the work of this run. */
const HARMLESS = new Set([
  ...['ask_owner', 'ask_secret', 'send_card', 'vault_catch', 'tool_search'],
  ...['files_write', 'sheet', 'doc'],
]);
const isHarmless = ({ a, external }: Case): boolean =>
  !external && (a.effect === 'read' || HARMLESS.has(a.tool));

interface Words {
  /** The newest message that came while the app was closed. */
  closed: string | null;
  /** The owner has proved others of this work. */
  hasProven: boolean;
}
/** The words that this run began with or took in, and those of the runs above it. */
function wordsOf(r: Reader, run: Run): Words {
  const all: Words = { closed: null, hasProven: false };
  for (
    let at: Run | null = run;
    at !== null;
    at = at.parentId === undefined ? null : findRun(r, at.parentId)
  ) {
    const rows = r
      .prepare(
        "SELECT id, proof FROM messages WHERE run_id = ? AND role = 'owner' AND proof IS NOT NULL ORDER BY n DESC",
      )
      .all([at.id]);
    for (const row of rows) {
      if (!String(row['proof']).startsWith('closed:')) all.hasProven = true;
      else all.closed ??= String(row['id']);
    }
  }
  return all;
}

/** Nothing but such words is behind this act. */
export function isClosed(c: Case): boolean {
  if (isHarmless(c) || !isLockOn(c.t)) return false;
  const { closed, hasProven } = wordsOf(c.t, c.run);
  return closed !== null && !hasProven;
}
/**
 * The owner has opened the app and gone on with such a talk. What they order there is done; what else the work would do
 * could come from the words before, so it is asked about.
 */
export function isMixed(c: Case): boolean {
  if (isHarmless(c) || !isLockOn(c.t)) return false;
  const { closed, hasProven } = wordsOf(c.t, c.run);
  return closed !== null && hasProven;
}

type Hold = (t: Tx, messageId: string) => void;
const holds = new Registry<'hold', Hold>('keeper of requests');
/** In `wire`. Called in the transaction that has refused an act for a closed app. */
export const setClosedHold = (fn: Hold): void => {
  holds.add('hold', fn);
};
/** Keeps it for the owner. It throws when nobody could, and then the act is asked about instead. */
export function holdClosed(t: Tx, run: Run): void {
  const id = wordsOf(t, run).closed;
  const hold = holds.get('hold');
  if (id === null || hold === undefined) throw new Error('nobody keeps this request');
  hold(t, id);
}
