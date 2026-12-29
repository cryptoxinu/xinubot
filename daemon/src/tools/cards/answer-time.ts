import { beganAll } from '../../engine/links.ts';
import { type Reader, readRun } from '../../engine/rows.ts';
import type { Store } from '../../store/index.ts';
import { facts } from '../files/parts.ts';
import type { ToolContext, ToolResult, ToolWait } from '../types.ts';

const NO_END = Number.MAX_SAFE_INTEGER;
/**
 * The wait of a run for the answer to its question. It lasts until the owner answers, writes something else or stops it: no
 * time takes a question from them, however long they were away, and whoever began the work (R-707).
 */
export const FOR_ANSWER: ToolWait & { needs: 'question' } = { needs: 'question', expiresAt: NO_END };

/** The question of an earlier time of the same routine is still open, whoever of its helpers has asked it. */
function isAsked(r: Reader, runId: string): boolean {
  const began = beganAll(r, readRun(r, runId));
  if (began.automation === undefined) return false;
  return r
    .prepare(
      `SELECT c.run_id AS id FROM cards c JOIN runs r ON r.id = c.run_id
       WHERE c.state = 'open' AND r.state = 'needs_owner' AND r.needs = 'question'`,
    )
    .all([])
    .some(({ id }) => {
      const other = beganAll(r, readRun(r, String(id)));
      return other.id !== began.id && other.bot === began.bot && other.automation === began.automation;
    });
}
const NOTE =
  'An earlier run of this automation still waits for an answer of the owner, and only one question of it is open at a time. Do now all that needs no answer. Say in your result what is left, and what you need to know for it.';
/** So that the days of a routine pile up no questions, the next time of it asks none and does the rest. Null: it may ask. */
export const notAsked = (store: Store, ctx: Pick<ToolContext, 'runId'>): ToolResult | null =>
  store.readTx((r) => isAsked(r, ctx.runId))
    ? { origin: 'system', content: facts({ status: 'not_asked', note: NOTE }) }
    : null;
