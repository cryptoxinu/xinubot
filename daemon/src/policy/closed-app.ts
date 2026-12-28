import { type Reader, findRun } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import type { Tx } from '../store/index.ts';
import { Registry } from '../registry.ts';
import type { Case } from './case.ts';

// R-704: what the owner's device sends while their app is closed could be anybody who holds it. It is read and answered,
// and the first act with weight ends there: nothing is done, and the owner is asked to open the app.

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

/** The newest message that came while the app was closed, in this run or one above it. */
export function closedMessageOf(r: Reader, run: Run): string | null {
  for (
    let at: Run | null = run;
    at !== null;
    at = at.parentId === undefined ? null : findRun(r, at.parentId)
  ) {
    const row = r
      .prepare(
        "SELECT id FROM messages WHERE run_id = ? AND role = 'owner' AND proof GLOB 'closed:*' ORDER BY n DESC LIMIT 1",
      )
      .get([at.id]);
    if (row !== undefined) return String(row['id']);
  }
  return null;
}

/** One such message closes the whole run: what it said cannot be told apart from what the others did. */
export const isClosed = (c: Case): boolean => !isHarmless(c) && closedMessageOf(c.t, c.run) !== null;

type Hold = (t: Tx, messageId: string) => void;
const holds = new Registry<'hold', Hold>('keeper of requests');
/** In `wire`. Called in the transaction that has refused an act for a closed app. */
export const setClosedHold = (fn: Hold): void => {
  holds.add('hold', fn);
};
export function holdClosed(t: Tx, run: Run): void {
  const id = closedMessageOf(t, run);
  if (id !== null) holds.get('hold')?.(t, id);
}
