import type { Labels } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import { type MailRef, type Whole, mailRow } from '../../connectors/mail/index.ts';
import { LEAVE_BODY } from '../../connectors/mail/leave.ts';
import type { Leaving } from '../../connectors/mail/types.ts';
import { domainOf, shownHandle } from '../../connectors/shared/handles.ts';
import { dayOf, ownerZone } from '../../engine/zone.ts';
import { Unlogged, XinuError } from '../../errors.ts';
import { ours, readLabels as labelsOf, underOf, whyNot as whyOf } from '../account-answers.ts';
import { requireGoing } from '../limits.ts';
import { CannotDo } from '../outcome.ts';
import type { ActionFacts, ToolContext, ToolResult } from '../types.ts';
import { type MailToolParts, refSource } from './read.ts';

// Leaving a mailing list (R-632): one request with a fixed text, to the one address of the mail's own header that its mail
// service vouches for, each time after a yes of the owner to this very mail. The address is told to nobody.

export const LEAVE = 'leave_list';
export interface LeaveArgs {
  ref: MailRef;
}
const ANSWER_MS = 20_000;
const FORM = 'application/x-www-form-urlencoded';

/**
 * The signing sheet names the destination host first. The sender chose the list name.
 * Only the digest of the full address belongs in the target.
 */
interface Target {
  account: string;
  threadId: string;
  messageId: string;
  sender: string;
  listName: string;
  listIdDigest: string | null;
  host: string;
  addressDigest: string;
}
interface Found {
  account: Account;
  target: Target;
  inSpam: boolean;
  leave: Leaving;
}

/** The mail as it is now. Null: it has no safe way. */
async function look(p: MailToolParts, ref: MailRef, ctx: ToolContext): Promise<Found | null> {
  const account = p.store().readTx((r) => mailRow(r, ref.account, ctx.space));
  let w: Whole;
  try {
    w = await p.mail.whole(account, ref, underOf(p, account, ctx));
  } catch (e) {
    if (ctx.signal.aborted || (e instanceof XinuError && e.code === 'not_found')) throw e;
    const code = e instanceof XinuError ? e.code : 'tool_failed';
    throw new Unlogged(code, `${whyOf(p, account, e)}. Go on without it, and say so`);
  }
  const { list, from } = w;
  if (list === undefined || list.leave === null || from === null) return null;
  const { leave } = list;
  const { threadId, messageId } = ref;
  return {
    ...{ account, leave, inSpam: w.spam },
    target: {
      ...{ account: account.id, threadId, messageId, sender: from.handle.value },
      ...{ listName: p.mask(list.name).text, listIdDigest: list.listIdDigest },
      ...{ host: leave.host, addressDigest: leave.digest },
    },
  };
}

/** Each word of a stranger on a line of its own and further in, so that none can be taken for one of ours. */
function cardText(p: MailToolParts, found: Found, stepId: string): string {
  const { account, target, leave, inSpam } = found;
  const { sender, listName, host } = target;
  return [
    'Ask a mailing list to take you off',
    `The list, as it calls itself:\n    ${listName === '' ? '(no name)' : listName}`,
    `Its mail came from:\n    ${shownHandle({ kind: 'email', value: sender })}`,
    `To your mailbox:\n    ${account.label}`,
    `The request goes to:\n    ${host}`,
    ...(leave.isSenders ? [] : [`The sender chose a destination outside ${domainOf(sender)}.`]),
    ...(inSpam ? ['This message is in spam.'] : []),
    ...history(p, found, stepId),
    'The site sees your home IP address and learns that someone reads this mailbox.',
  ].join('\n');
}

/**
 * The destination can change with each message. Without a List-ID only the same mail is a match.
 * Older targets lack the digest field altogether. Their names are clues only, never approval data.
 * Dispatch precedes the HTTP call, so keep uncertain attempts separate and exclude this step on recheck.
 */
function history(p: MailToolParts, { account, target }: Found, stepId: string): string[] {
  const { sender, listIdDigest, listName, messageId, threadId } = target;
  return p.store().readTx((r) => {
    const rows = r
      .prepare(
        `WITH prior AS (
           SELECT dispatched_at, state = 'confirmed' AS confirmed,
             CASE
               WHEN json_extract(target, '$.listIdDigest') = :listIdDigest THEN 'list'
               WHEN :listIdDigest IS NULL AND json_extract(target, '$.listIdDigest') IS NULL
                 AND json_extract(target, '$.threadId') = :threadId
                 AND json_extract(target, '$.messageId') = :messageId THEN 'message'
               WHEN json_type(target, '$.listIdDigest') IS NULL AND :listName <> ''
                 AND coalesce(json_extract(target, '$.listName'), json_extract(target, '$.list')) = :listName
                 THEN 'name'
             END AS matched
           FROM actions WHERE tool = 'mail' AND operation = :operation AND account = :account
             AND binding = :binding AND step_id <> :stepId AND dispatched_at IS NOT NULL
             AND state IN ('dispatched', 'confirmed', 'unconfirmed')
             AND coalesce(json_extract(target, '$.sender'), json_extract(target, '$.from')) = :sender
         )
         SELECT matched, confirmed, max(dispatched_at) AS at FROM prior WHERE matched IS NOT NULL
         GROUP BY matched, confirmed ORDER BY at DESC, matched, confirmed DESC`,
      )
      .all({
        operation: LEAVE,
        account: account.id,
        binding: account.binding,
        stepId,
        sender,
        listIdDigest,
        listName,
        messageId,
        threadId,
      });
    if (rows.length === 0) return [];
    const zone = ownerZone(r);
    return rows.map((row) => {
      const day = dayOf(Number(row['at']), zone).name;
      if (row['matched'] === 'name')
        return row['confirmed'] === 1
          ? `You asked a list with the same name and sender to take you off on ${day}. It may be a different list.`
          : `A request from ${day} may not have reached a list with the same name and sender. It may be a different list.`;
      if (row['confirmed'] !== 1) return `It is unclear whether this list received your request from ${day}.`;
      return row['matched'] === 'message'
        ? `You asked to leave using this message on ${day}.`
        : `You asked this list before, on ${day}.`;
    });
  });
}

/** Without a safe way nobody is asked, and nothing else is offered. */
export async function leaveFacts(p: MailToolParts, a: LeaveArgs, ctx: ToolContext): Promise<ActionFacts> {
  const found = await look(p, a.ref, ctx);
  if (found === null) throw new CannotDo('no_safe_way');
  const { account, target } = found;
  const { listName, sender } = target;
  return {
    ...{ subject: { kind: 'account', account: account.id }, risks: [], account: account.id, machine: 'host' },
    target: { ...target },
    // What the owner leaves is the mailing, and not their own mailbox.
    sites: { name: listName.trim() || domainOf(sender), others: [] },
    payload: new TextEncoder().encode(cardText(p, found, ctx.stepId)),
  };
}

export async function leaveList(p: MailToolParts, ctx: ToolContext): Promise<ToolResult> {
  // Only what the owner has seen is carried out, whatever the call says.
  if (ctx.approved === undefined) throw new XinuError('policy_blocked', 'the owner has not been asked');
  const seen = ctx.approved.target as unknown as Target;
  const no = (text: string): ToolResult => ({
    ...ours(text),
    ...{ applied: false, labels: ownWords(ctx, seen) },
  });
  let found: Found | null;
  try {
    found = await look(p, seen, ctx);
  } catch (e) {
    if (ctx.signal.aborted || !(e instanceof XinuError)) throw e;
    // It was only looked at.
    return no(`${e.code}: ${e.message}. Nothing went out`);
  }
  if (
    found === null ||
    (Object.keys(found.target) as (keyof Target)[]).some((k) => found.target[k] !== seen[k]) ||
    cardText(p, found, ctx.stepId) !== new TextDecoder().decode(ctx.approved.payload)
  )
    return no('This mail is not what the owner said yes to any more, so nothing went out.');
  const status = await ask(p, found.leave, ctx);
  if (status === null) return no('The list could not be reached, so nothing went out.');
  if (isRefusal(status)) return no(`The list did not take it: it answered with ${status}.`);
  if (status < 200 || status > 299)
    throw unsure(`the list answered with ${status}, which does not say whether it took the request`);
  return {
    content: [
      {
        type: 'text',
        text: 'The list was asked to take you off. Whether it does so, nobody can say yet: do not call it done.',
      },
    ],
    ...{ origin: 'system', labels: ownWords(ctx, seen) },
    // No look can show it: whether mail of the list still comes is seen in weeks.
    receipt: {
      ...{ level: 'submitted', at: ctx.clock.now() },
      ref: { host: seen.host, status, outcome: 'asked' },
    },
  };
}

/** One request. Null: nothing of it has left. When it broke off after that, nobody knows whether the list heard it. */
async function ask(p: MailToolParts, { url }: Leaving, ctx: ToolContext): Promise<number | null> {
  let isOut = false;
  try {
    const { status } = await p.http.ask({
      ...{ url: new URL(url), method: 'POST', body: LEAVE_BODY, headers: { 'content-type': FORM } },
      ...{ asker: { credentialId: 'mail', runId: ctx.runId }, signal: ctx.signal, totalMs: ANSWER_MS },
      // Not a byte of what it writes is read, and an address to which it sends on is not asked.
      ...{ maxBytes: 0, wants: () => false },
      onLine() {
        requireGoing(ctx);
        isOut = true;
      },
    });
    return status;
  } catch (e) {
    if (!isOut) return null;
    throw unsure('nobody knows whether the list heard it', e);
  }
}

/**
 * Only a no to the request itself says that nothing was done. A list that sends us on, breaks, or says that time ran out
 * may have taken the owner off before that.
 */
const isRefusal = (status: number): boolean => status >= 400 && status < 500 && status !== 408;
/** The request has left, and what came of it stays open: it is neither called done nor sent again. */
const unsure = (because: string, e?: unknown): XinuError =>
  new XinuError(e instanceof XinuError ? e.code : 'tool_failed', because, { applied: 'unknown', because });

/** Private, and with no word in it that a stranger has written. */
const ownWords = (ctx: ToolContext, { account, threadId, messageId }: Target): Labels => ({
  ...labelsOf(ctx.space, [refSource({ account, threadId, messageId })]),
  untrusted: false,
});
