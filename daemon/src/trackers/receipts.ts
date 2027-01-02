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

/** When the message with this id was sent, as the mail tool says it. */
export function receiptSentAt(first: string, ref: string): number | undefined {
  let facts: unknown;
  try {
    facts = JSON.parse(first);
  } catch {
    return undefined;
  }
  if (!isObject(facts)) return undefined;
  const mails = Array.isArray(facts['mails']) ? facts['mails'] : [facts['mail']];
  for (const mail of mails) {
    const at = isObject(mail) ? mail['ref'] : null;
    if (!isObject(mail) || !isObject(at) || at['messageId'] !== ref) continue;
    const sent = typeof mail['date'] === 'string' ? Date.parse(mail['date']) : NaN;
    return Number.isNaN(sent) ? undefined : sent;
  }
  return undefined;
}

const mailKey = (ref: string, account?: string): string => JSON.stringify([account ?? null, ref]);
/** A picture has the same name each time that it is given, as the name is made of what it shows. */
const pictureKey = (ref: string): string => JSON.stringify(['picture', ref, '']);
export const isPictureKey = (key: string): boolean => key.startsWith('["picture",');

export type OriginalAccount = (runId: string, ref: string, digest: string) => string | undefined;

/** The mails and the pictures that the rows of a tracker of receipts are from. */
export interface ReceiptSources {
  /** By the id of a row: what created it, and so is its name. */
  own: Map<string, string>;
  /** By the name of a source that came to a row later: the id of that row. */
  later: Map<string, string>;
  /** By the id of a row: when the newest mail of it was sent, and the newest that corrects an earlier one. */
  sent: Map<string, { last?: number; corrected?: number }>;
}
export function receiptSources(r: Reader, c: Collection, original?: OriginalAccount): ReceiptSources | null {
  if (!isReceipts(c)) return null;
  // Only the source that created a row identifies it.
  // Keep removed rows here too so Undo can check whether the same mail has since been imported again.
  const rows = r
    .prepare(
      `SELECT x.id, x.deleted_at, h.rev, h.run_id, e.value ->> 'kind' AS kind, e.value ->> 'ref' AS ref,
            e.value ->> 'account' AS account, e.value ->> 'digest' AS digest,
            e.value ->> 'sentAt' AS sent_at, e.value ->> 'corrects' AS corrects
     FROM records x JOIN record_history h ON h.record_id = x.id, json_each(h.evidence) e
     WHERE x.space = ? AND x.collection = ? AND e.value ->> 'kind' IN ('mail', 'picture')
       AND e.value ->> 'field' IS NULL AND (h.rev = 1 OR (h.undone_by IS NULL AND h.device_id IS NULL))
     ORDER BY x.id, h.rev`,
    )
    .all([c.space, c.slug]);
  const [mails, later] = [new Map<string, string>(), new Map<string, string>()];
  const sent: ReceiptSources['sent'] = new Map();
  for (const row of rows) {
    const { id, ref, account, run_id: runId, digest } = row;
    if (typeof ref !== 'string') continue;
    noteSent(sent, String(id), {
      ...(typeof row['sent_at'] === 'number' ? { sentAt: row['sent_at'] } : {}),
      ...(row['corrects'] === 1 ? { corrects: true } : {}),
    });
    if (row['rev'] !== 1 || row['kind'] === 'picture') {
      const key =
        row['kind'] === 'picture'
          ? pictureKey(ref)
          : mailKey(ref, typeof account === 'string' ? account : undefined);
      if (row['rev'] === 1) mails.set(String(id), key);
      else if (row['deleted_at'] === null && !later.has(key)) later.set(key, String(id));
      continue;
    }
    const known =
      typeof account === 'string'
        ? account
        : typeof runId === 'string' && typeof digest === 'string'
          ? original?.(runId, ref, digest)
          : undefined;
    mails.set(String(id), mailKey(ref, known));
  }
  return { own: mails, later, sent };
}
/** What one more source of a row says of when the shop wrote. */
export function noteSent(
  sent: ReceiptSources['sent'],
  id: string,
  { sentAt, corrects }: Pick<Evidence, 'sentAt' | 'corrects'>,
): void {
  if (sentAt === undefined) return;
  const was = sent.get(id) ?? {};
  sent.set(id, {
    last: Math.max(was.last ?? sentAt, sentAt),
    ...(corrects === true
      ? { corrected: Math.max(was.corrected ?? sentAt, sentAt) }
      : was.corrected === undefined
        ? {}
        : { corrected: was.corrected }),
  });
}

export const mailOf = (evidence: readonly Evidence[]): Evidence | undefined =>
  evidence.find((e) => e.kind === 'mail' && e.field === undefined);

/** The name of the source of a receipt, when it is one that can come again: a mail or a picture. */
export const receiptSource = (evidence: readonly Evidence[]): string | undefined => {
  const mail = mailOf(evidence);
  if (mail !== undefined) return mailKey(mail.ref, mail.account);
  const picture = evidence.find((e) => e.kind === 'picture' && e.field === undefined);
  return picture === undefined ? undefined : pictureKey(picture.ref);
};
