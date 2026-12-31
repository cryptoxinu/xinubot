import type { JsonObject, Labels } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import { Unlogged, XinuError } from '../../errors.ts';
import { type Action, EffectNotApplied, type LookedUp } from '../../engine/types.ts';
import type { LabelChange } from '../../connectors/mail/change/index.ts';
import { holds, requestedIds } from '../../connectors/mail/change/types.ts';
import { type MailRef, type Standing, configOf, mailRow } from '../../connectors/mail/index.ts';
import { visible } from '../../policy/odd-characters.ts';
import { CannotDo } from '../outcome.ts';
import { argsText } from '../schema.ts';
import type { ActionFacts, ToolContext, ToolResult } from '../types.ts';
import { readLabels as labelsOf, underOf, whyNot as whyOf } from '../account-answers.ts';
import { type MailToolParts, refSource } from './read.ts';

// Labels, the archive and the Trash as effects outside (rule 31): each is an action with the mail in its target, so it is judged, written
// down, done once and looked up when nobody knows what came of it.

export type ChangeOp = 'label' | 'archive' | 'trash';
const CHANGES: readonly string[] = ['label', 'archive', 'trash'] satisfies ChangeOp[];
export const isChange = (op: string): op is ChangeOp => CHANGES.includes(op);
export interface ChangeArgs {
  ref: MailRef;
  add?: string[];
  remove?: string[];
}
const LEFT = 'it is neither in the inbox nor in the archive, so it was left where it is';
const wantedIn = ({ add = [], remove = [] }: ChangeArgs): LabelChange => ({ add, remove });

function sameIds(kept: unknown, wanted: LabelChange, now: Standing): boolean {
  if (!Array.isArray(kept) || now.labelIds === undefined) return false;
  const ids = requestedIds(wanted, now.labelIds);
  return kept.length === ids.length && ids.every((id, i) => id === kept[i]);
}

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
      `more_access_needed: ${account.label} may only be read so far. The owner has been asked to allow labels, archiving and the Trash. Go on without it, and say so`,
      { reason: 'more_access_needed' },
    );
  const { from, subject, labelIds, place } = await standingOf(p, account, a.ref, ctx);
  // Undo knows the way back to these two alone, and nobody is asked about a move that would not happen.
  if (op === 'trash' && place !== 'inbox' && place !== 'archive')
    throw new XinuError('invalid_argument', LEFT);
  const { threadId, messageId } = a.ref;
  return {
    ...{ subject: { kind: 'account', account: account.id }, risks: [], account: account.id, machine: 'host' },
    // It touches the owner's own mailbox alone, and what it takes to undo it stands in the action.
    reach: 'own',
    // A server with folders alone gives a moved mail another number and need not say which. Then no Undo finds it in the
    // Trash, and nobody knows that before the move, so the owner is asked first.
    ...(op === 'trash' && configOf(account).backend === 'imap' ? {} : { keepsEarlier: true }),
    ...(op === 'trash' ? { trashes: 1, deletes: true } : {}),
    target: {
      ...{ account: account.id, threadId, messageId },
      ...{ from: from?.handle.value ?? '', subject: visible(p.mask(subject).text) },
      ...(op === 'label' ? { add: [...(a.add ?? [])], remove: [...(a.remove ?? [])] } : {}),
      ...(op === 'label' && labelIds !== undefined
        ? { gmailLabelIds: requestedIds(wantedIn(a), labelIds) }
        : {}),
      // Where the Undo puts it back when nobody saw the answer of the service.
      ...(op === 'trash' ? { place } : {}),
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
    const wanted = wantedIn(a);
    if (configOf(account).backend === 'gmail' && !sameIds(ctx.approved?.target['gmailLabelIds'], wanted, was))
      throw new EffectNotApplied('the mail service did not confirm the requested label ids');
    const remember = (ids: ReadonlyMap<string, string>): void => {
      if (ctx.key === undefined) throw new EffectNotApplied('there is no action for the labels');
      const { key } = ctx;
      p.store().tx((t) => {
        p.states().keepLabelIds(t, key, requestedIds(wanted, ids));
      });
    };
    const { add, remove, isSeen } = await p.changes.label(account, messageId, was, wanted, remember, under);
    const facts = { added: [...add], removed: [...remove] };
    const isChanged = add.length + remove.length > 0;
    return done(
      { ...facts, ...(isChanged ? {} : { note: 'it was labelled like that already' }) },
      facts,
      isSeen,
    );
  }
  if (op === 'trash') {
    const trashed = await p.changes.trash(account, messageId, was, under);
    if (trashed === null) return done({ trashed: false, note: LEFT }, { moved: false }, true);
    return done(
      { trashed: true, note: 'in the Trash of the mailbox; the owner has a notice with Undo' },
      { moved: true, messageId: trashed.id, from: trashed.from },
      trashed.isSeen,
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
    // Losing the old id (including after an IMAP move) says nothing about the destination.
    if (e instanceof XinuError && (e.code === 'not_found' || e.code === 'outcome_unknown')) return 'unknown';
    throw e;
  }
  if (op !== 'label') return now.place === (op === 'trash' ? 'bin' : 'archive') ? 'applied' : 'unknown';
  const names = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
  if (!names(add) || !names(remove) || add.length + remove.length === 0) return 'unknown';
  if (configOf(row).backend === 'gmail') {
    // Older actions with names alone cannot distinguish a removal from a rename.
    const ids = 'gmailLabelIds' in a.facts ? a.facts.gmailLabelIds : a.target['gmailLabelIds'];
    if (!sameIds(ids, { add, remove }, now)) return 'unknown';
  }
  const { labels } = now;
  const isSo = labels !== null && add.every((l) => holds(labels, l)) && !remove.some((l) => holds(labels, l));
  // A refusal is settled at dispatch. After an interrupted write the old state can still be visible.
  return isSo ? 'applied' : 'unknown';
}
