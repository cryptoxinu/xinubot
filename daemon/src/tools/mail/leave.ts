import type { Labels } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import { type MailRef, type Whole, mailRow } from '../../connectors/mail/index.ts';
import { LEAVE_BODY } from '../../connectors/mail/leave.ts';
import type { Leaving } from '../../connectors/mail/types.ts';
import { shownHandle } from '../../connectors/shared/handles.ts';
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

/** What the owner says yes to. `addressDigest`: which address it was, for code alone. */
interface Target {
  account: string;
  threadId: string;
  messageId: string;
  from: string;
  list: string;
  host: string;
  addressDigest: string;
}
interface Found {
  account: Account;
  target: Target;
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
    ...{ account, leave },
    target: {
      ...{ account: account.id, threadId, messageId, from: from.handle.value },
      ...{ list: p.mask(list.name).text, host: leave.host, addressDigest: leave.digest },
    },
  };
}

/** Each word of a stranger on a line of its own and further in, so that none can be taken for one of ours. */
const cardText = ({ from, list, host }: Target, label: string): string =>
  [
    'Ask a mailing list to take you off',
    `The list, as it calls itself:\n    ${list === '' ? '(no name)' : list}`,
    `Its mail came from:\n    ${shownHandle({ kind: 'email', value: from })}`,
    `To your mailbox:\n    ${label}`,
    `The request goes to:\n    ${host}`,
    'It says nothing but that you want to leave, and tells them that somebody reads this mailbox.',
  ].join('\n');

/** Without a safe way nobody is asked, and nothing else is offered. */
export async function leaveFacts(p: MailToolParts, a: LeaveArgs, ctx: ToolContext): Promise<ActionFacts> {
  const found = await look(p, a.ref, ctx);
  if (found === null) throw new CannotDo('no_safe_way');
  const { account, target } = found;
  return {
    ...{ subject: { kind: 'account', account: account.id }, risks: [], account: account.id, machine: 'host' },
    target: { ...target },
    payload: new TextEncoder().encode(cardText(target, account.label)),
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
    (Object.keys(found.target) as (keyof Target)[]).some((k) => found.target[k] !== seen[k])
  )
    return no('This mail is not what the owner said yes to any more, so nothing went out.');
  const status = await ask(p, found.leave, ctx);
  if (status === null) return no('The list could not be reached, so nothing went out.');
  if (status < 200 || status > 299)
    return no(`The list did not take it: it answered with ${status}. The owner is still on it.`);
  return {
    content: [
      {
        type: 'text',
        text: 'The list was asked to take you off. Whether it does so, nobody can say yet: do not call it done.',
      },
    ],
    ...{ origin: 'system', labels: ownWords(ctx, seen) },
    receipt: { level: 'submitted', ref: { host: seen.host, status }, at: ctx.clock.now() },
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
    const because = 'nobody knows whether the list heard it';
    throw new XinuError(e instanceof XinuError ? e.code : 'tool_failed', because, {
      ...{ applied: 'unknown', because },
    });
  }
}

/** Private, and with no word in it that a stranger has written. */
const ownWords = (ctx: ToolContext, { account, threadId, messageId }: Target): Labels => ({
  ...labelsOf(ctx.space, [refSource({ account, threadId, messageId })]),
  untrusted: false,
});
