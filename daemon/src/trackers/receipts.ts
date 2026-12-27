import type { Reader } from '../engine/rows.ts';
import { isObject } from '../store/tx.ts';
import { refuse } from './refuse.ts';
import type { Collection, Evidence } from './types.ts';

/** The original recipe is still in the files of existing trackers. Respect custom keys. */
export const isReceipts = (c: Collection): boolean =>
  c.slug === 'receipts' && ['shop,date,total', 'shop,date,total,number'].includes(c.schema.key.join(','));

/** The original recipe already had the number column. Leave the owner's file as it is. */
export const keyFieldsOf = (c: Collection): readonly string[] =>
  isReceipts(c) &&
  c.schema.key.length === 3 &&
  c.schema.fields.some((f) => f.name === 'number' && f.type === 'text')
    ? [...c.schema.key, 'number']
    : c.schema.key;

/**
 * Only the mail tool's first block gives the message ids. A body or snippet cannot name the account.
 * Null means no exact match. Older plain-text results have no account and keep their own key.
 */
export function receiptAccount(first: string, ref: string, historical: boolean): string | null | undefined {
  if (!first.trimStart().startsWith('{')) return undefined;
  let facts: unknown;
  try {
    facts = JSON.parse(first);
  } catch {
    // An incomplete block cannot identify a message.
    return null;
  }
  if (!isObject(facts)) return null;
  const mails = Array.isArray(facts['mails']) ? facts['mails'] : [facts['mail']];
  let account: string | null = null;
  for (const mail of mails) {
    const at = isObject(mail) ? mail['ref'] : null;
    if (!isObject(at) || at['messageId'] !== ref) continue;
    const id = at['account'];
    if (typeof id !== 'string' || id === '') return null;
    if (account !== null && account !== id) {
      if (historical) return null;
      return refuse('source', 'matches several mailboxes. Read the mail in one account first');
    }
    account = id;
  }
  return account;
}

const mailKey = (ref: string, account?: string): string => JSON.stringify([account ?? null, ref]);

export type OriginalAccount = (runId: string, ref: string, digest: string) => string | undefined;

export function receiptMails(
  r: Reader,
  c: Collection,
  original?: OriginalAccount,
): Map<string, string> | null {
  if (!isReceipts(c)) return null;
  // Only the mail that created a row identifies it. Later edits may cite other sources.
  // Keep removed rows here too so Undo can check whether the same mail has since been imported again.
  const rows = r
    .prepare(
      `SELECT x.id, h.run_id, e.value ->> 'ref' AS ref,
            e.value ->> 'account' AS account, e.value ->> 'digest' AS digest
     FROM records x JOIN record_history h ON h.record_id = x.id AND h.rev = 1, json_each(h.evidence) e
     WHERE x.space = ? AND x.collection = ? AND e.value ->> 'kind' = 'mail' AND e.value ->> 'field' IS NULL`,
    )
    .all([c.space, c.slug]);
  const mails = new Map<string, string>();
  for (const row of rows) {
    const { id, ref, account, run_id: runId, digest } = row;
    if (typeof ref !== 'string') continue;
    const known =
      typeof account === 'string'
        ? account
        : typeof runId === 'string' && typeof digest === 'string'
          ? original?.(runId, ref, digest)
          : undefined;
    mails.set(String(id), mailKey(ref, known));
  }
  return mails;
}

export const mailOf = (evidence: readonly Evidence[]): Evidence | undefined =>
  evidence.find((e) => e.kind === 'mail' && e.field === undefined);

export const receiptMail = (evidence: readonly Evidence[]): string | undefined => {
  const mail = mailOf(evidence);
  return mail === undefined ? undefined : mailKey(mail.ref, mail.account);
};
