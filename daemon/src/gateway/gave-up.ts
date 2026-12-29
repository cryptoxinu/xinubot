import type { MessageBlock } from '@xinu/proto';
import type { SqlDriver } from '../store/index.ts';
import { namesSecret } from '../vault/suspect.ts';

/*
 * A run that had read "[vault: Held back]" can have ended with a question for that very word. When the reader has named it
 * since, the run goes on by itself, and the owner need not ask again.
 */

type Reader = Pick<SqlDriver, 'prepare'>;

const HELD = /(?<!\p{L})(?:held|holding|kept) back(?!\p{L})/iu;
/** "I need the Hulu password", "I can't sign in without the code", "What is the PIN?". */
const WANTS =
  /(?<!\p{L})(?:can(?:no|['’])?t|can not|could(?:n['’]t| not)|(?:not|un)(?: been)? ?able|need|waiting|until|once|as soon as|send|give|tell|share|enter|missing|without|(?:don['’]t|do not) (?:have|know|see)|what(?:['’]s| is| are)|which)(?!\p{L})/iu;
/** "Need anything else?" is no question for a secret. */
const NOTHING_MORE = /(?<!\p{L})(?:anything|something|what) else(?!\p{L})/iu;

/** Whether somebody who says this waits for a secret of the owner. */
export const wantsSecret = (said: string): boolean =>
  HELD.test(said) ||
  said.split(/(?<=[.!?])\s|\n/).some((s) => namesSecret(s) && WANTS.test(s) && !NOTHING_MORE.test(s));

/** Whether the last that this run said, or a question of it that is still open, waits for such a word. */
export function gaveUp(r: Reader, runId: string): boolean {
  const last = r
    .prepare("SELECT blocks FROM messages WHERE run_id = ? AND role = 'bot' ORDER BY n DESC LIMIT 1")
    .get([runId]);
  const open = r
    .prepare(
      `SELECT kind, body ->> '$.prompt' AS prompt FROM cards
       WHERE run_id = ? AND state = 'open' AND kind IN ('question', 'secret_form')`,
    )
    .all([runId]);
  const blocks = last === undefined ? [] : (JSON.parse(String(last['blocks'])) as MessageBlock[]);
  return (
    blocks.some((b) => b.type === 'text' && wantsSecret(b.text)) ||
    open.some((c) => c['kind'] === 'secret_form' || wantsSecret(String(c['prompt'] ?? '')))
  );
}
