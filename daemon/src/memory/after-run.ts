import { putNotice } from '../engine/health.ts';
import type { Tx } from '../store/index.ts';
import type { Ledger } from './ledger.ts';
import type { Reader } from './types.ts';
import { showWanted } from './wanted.ts';

export const TOLD = 'memory_told';

export interface UnderAnswer {
  ledger: Ledger;
  nameOf: (bot: string) => string;
  upToDate: (t: Tx, proposalId: string) => string;
}

/**
 * What stands under an answer when its run has ended: that the bot knows something from now on that only another one was
 * told, with an undo (rule 34), and one proposal that the question was about (rule 28). Doing it again adds nothing.
 */
export function underAnswer(t: Tx, { ledger, nameOf, upToDate }: UnderAnswer, runId: string): void {
  const told = t
    .prepare(
      `SELECT a.id, r.thread_id, r.bot FROM memory_audit a JOIN runs r ON r.id = a.run_id
       WHERE a.op = 'audience' AND a.run_id = ? AND a.target ->> 'cause' = 'asked' AND a.after <> '{}'
         AND NOT EXISTS (SELECT 1 FROM memory_audit b WHERE b.op = 'told_card' AND b.after = a.id)`,
    )
    .all([runId]);
  for (const a of told) {
    const card = putNotice(t, {
      ...{ code: TOLD, text: `${nameOf(String(a['bot']))} now knows this too.`, actions: ['undo', 'ack'] },
      ...{ threadId: String(a['thread_id']), runId },
    });
    ledger.audit(t, { op: 'told_card', target: card ?? '', after: String(a['id']), origin: 'system' });
  }
  showWanted(t, runId, upToDate);
}

/** The change of who knows a thing that a notice takes back. */
export const toldBy = (r: Reader, cardId: string): string | null => {
  const row = r.prepare("SELECT after FROM memory_audit WHERE op = 'told_card' AND target = ?").get([cardId]);
  return row === undefined ? null : String(row['after']);
};
