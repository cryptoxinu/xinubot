import type { JsonObject, Labels } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import { Unlogged, XinuError } from '../../errors.ts';
import type { Action, LookedUp } from '../../engine/types.ts';
import type { LabelChange } from '../../connectors/mail/change/index.ts';
import { holds } from '../../connectors/mail/change/types.ts';
import { type MailRef, type Standing, mailRow } from '../../connectors/mail/index.ts';
import { visible } from '../../policy/odd-characters.ts';
import { CannotDo } from '../outcome.ts';
import { argsText } from '../schema.ts';
import type { ActionFacts, ToolContext, ToolResult } from '../types.ts';
import { readLabels as labelsOf, underOf, whyNot as whyOf } from '../account-answers.ts';
import { type MailToolParts, refSource } from './read.ts';

// Labels and the archive as effects outside (rule 31): each is an action with the mail in its target, so it is judged, written
// down, done once and looked up when nobody knows what came of it.

export type ChangeOp = 'label' | 'archive';
export const isChange = (op: string): op is ChangeOp => op === 'label' || op === 'archive';
export interface ChangeArgs {
  ref: MailRef;
  add?: string[];
  remove?: string[];
}
const wantedIn = ({ add = [], remove = [] }: ChangeArgs): LabelChange => ({ add, remove });

/** Whatever stands in the way is found here, before the owner is asked anything. */
export async function changeFacts(
  p: MailToolParts,
  op: ChangeOp,
  a: ChangeArgs,
  ctx: ToolContext,
): Promise<ActionFacts> {
  const account = p.store().readTx((r) => mailRow(r, a.ref.account, ctx.space));
  if (op === 'label') {
    if (!p.changes.hasLabels(account)) throw new CannotDo('imap_labels');
    p.changes.check(account, wantedIn(a));
  }
  if (!p.changes.isAllowed(account))
    throw new Unlogged(
      'needs_sign_in',
      `more_access_needed: ${account.label} may only be read so far. The owner has been asked to allow labels and archiving. Go on without it, and say so`,
      { reason: 'more_access_needed' },
    );
  const { from, subject } = await standingOf(p, account, a.ref, ctx);
  const { threadId, messageId } = a.ref;
  return {
    ...{ subject: { kind: 'account', account: account.id }, risks: [], account: account.id, machine: 'host' },
    // It touches the owner's own mailbox alone, and what it takes to undo it stands in the action.
    ...{ reach: 'own', keepsEarlier: true },
    target: {
      ...{ account: account.id, threadId, messageId },
      ...{ from: from?.handle.value ?? '', subject: visible(p.mask(subject).text) },
      ...(op === 'label' ? { add: [...(a.add ?? [])], remove: [...(a.remove ?? [])] } : {}),
    },
    payload: new TextEncoder().encode(argsText(a as unknown as JsonObject)),
  };
}
async function standingOf(
  p: MailToolParts,
  account: Account,
  ref: MailRef,
  ctx: ToolContext,
): Promise<Standing> {
  try {
    return await p.changes.standing(account, ref, underOf(p, account, ctx));
  } catch (e) {
    if (ctx.signal.aborted || (e instanceof XinuError && e.code === 'not_found')) throw e;
    const code = e instanceof XinuError ? e.code : 'tool_failed';
    throw new Unlogged(code, `${whyOf(p, account, e)}. Go on without it, and say so`);
  }
}

export async function change(
  p: MailToolParts,
  op: ChangeOp,
  a: ChangeArgs,
  ctx: ToolContext,
): Promise<ToolResult> {
  const account = p.store().readTx((r) => mailRow(r, a.ref.account, ctx.space));
  const under = underOf(p, account, ctx);
  let was: Standing;
  try {
    was = await standingOf(p, account, a.ref, ctx);
  } catch (e) {
    if (ctx.signal.aborted || !(e instanceof XinuError)) throw e;
    // It was only looked at.
    return {
      ...{ content: [{ type: 'text', text: `${e.code}: ${e.message}` }], origin: 'system' },
      ...{ isError: true, applied: false, labels: ownWords(ctx, account.id) },
    };
  }
  const { messageId } = a.ref;
  const done = (facts: JsonObject, ref: JsonObject, isSeen: boolean): ToolResult => ({
    ...{ content: [{ type: 'text', text: JSON.stringify(facts) }], origin: 'system' },
    labels: ownWords(ctx, refSource(a.ref)),
    // The answer of the service shows the mail as it is now, or it is looked up.
    receipt: {
      ...{ level: isSeen ? 'read_back' : 'submitted', at: ctx.clock.now() },
      ref: { ...ref, ...(isSeen ? {} : { unseen: true }) },
    },
  });
  if (op === 'label') {
    const { add, remove, isSeen } = await p.changes.label(account, messageId, was, wantedIn(a), under);
    const facts = { added: [...add], removed: [...remove] };
    const isChanged = add.length + remove.length > 0;
    return done(
      { ...facts, ...(isChanged ? {} : { note: 'it was labelled like that already' }) },
      facts,
      isSeen,
    );
  }
  const moved = await p.changes.archive(account, messageId, was, under);
  if (moved === null)
    return done(
      { archived: false, note: 'it is not in the inbox, so it was left where it is' },
      { moved: false },
      true,
    );
  return done(
    { archived: true, note: 'out of the inbox, and still in the mailbox' },
    { moved: true, messageId: moved.id },
    moved.isSeen,
  );
}

/** Private, and with no word in it that a stranger has written. */
const ownWords = (ctx: ToolContext, source: string): Labels => ({
  ...labelsOf(ctx.space, [source]),
  untrusted: false,
});

/** Reads how the mail stands now. What it was to become and is, was done. */
export async function changeLookup(p: MailToolParts, op: ChangeOp, a: Action): Promise<LookedUp> {
  const row = p.store().readTx((r) => mailRow(r, a.account ?? '', a.space));
  if (row.binding !== a.binding) return 'unknown';
  const { threadId, messageId } = a.target as { threadId: string; messageId: string };
  const { add, remove } = a.target;
  let now: Standing;
  try {
    now = await p.changes.standing(row, { threadId, messageId });
  } catch (e) {
    // Where a mail that is moved gets another id, it is in the inbox under this one no more.
    const isGone = e instanceof XinuError && e.code === 'not_found';
    if (isGone && op === 'archive' && !p.changes.hasLabels(row)) return 'applied';
    if (isGone) return 'unknown';
    throw e;
  }
  const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  const isSo =
    op === 'archive'
      ? now.place !== 'inbox'
      : names(add).every((l) => holds(now.labels, l)) && !names(remove).some((l) => holds(now.labels, l));
  if (isSo) return 'applied';
  // An empty success left this action unseen. The old labels or folder can still be visible for a while.
  return a.stateReason === 'unseen' ? 'unknown' : 'not_applied';
}
