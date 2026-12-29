import type { JsonObject, MailTarget } from '@xinu/proto';
import { signInOf } from '../../connections/rows.ts';
import type { DraftPlaces } from '../../connectors/mail/file-draft.ts';
import { mailRow } from '../../connectors/mail/index.ts';
import type { MailSender } from '../../connectors/mail/send.ts';
import { EffectNotApplied } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import { sameJson } from '../../policy/case.ts';
import { wholeText } from '../../voices/card.ts';
import type { Drafts } from '../../voices/drafts.ts';
import { readLabels } from '../account-answers.ts';
import { requireGoing } from '../limits.ts';
import type { ActionFacts, ToolContext, ToolResult } from '../types.ts';
import type { MailToolParts } from './read.ts';

export interface SaveParts extends DraftPlaces {
  drafts: () => Drafts;
  sender: MailSender;
}
export const SAVE = 'save_draft';
export interface SaveArgs {
  draftId: string;
  rev: number;
}

/** A bot names an existing revision in this chat. It cannot supply a mailbox, addresses or file hashes. */
function selected(p: MailToolParts, a: SaveArgs, ctx: ToolContext) {
  const places = p.save;
  if (!places) throw new XinuError('unsupported', 'Saving in Mail is switched off.');
  const drafts = places.drafts();
  return p.store().readTx((r) => {
    const d = drafts.read(r, a.draftId);
    if (d.threadId !== ctx.threadId || d.space !== ctx.space || d.channel !== 'mail' || d.bot !== ctx.bot)
      throw new XinuError('not_found', 'Choose a mail draft in this conversation.');
    if (d.rev !== a.rev || drafts.stateOf(r, d) !== 'open' || d.context.toGo !== undefined)
      throw new XinuError('superseded', 'Use the current open draft.');
    const row = mailRow(r, d.accountId, ctx.space);
    const mail = d.target as unknown as MailTarget;
    if (mail.channel !== 'mail' || mail.account !== row.id || !mail.from)
      throw new XinuError('superseded', 'Choose the sending account again.');
    const target: JsonObject = {
      draftId: d.id,
      rev: d.rev,
      account: row.id,
      signIn: signInOf(r, row),
      mail: d.target,
    };
    return { places, row, mail, target, text: Buffer.from(wholeText(drafts.textOf(r, d), d)) };
  });
}
export function saveFacts(p: MailToolParts, a: SaveArgs, ctx: ToolContext): Promise<ActionFacts> {
  const { row, target, text } = selected(p, a, ctx);
  if (!p.changes.isAllowed(row))
    throw new XinuError('needs_sign_in', 'Allow changes to this mailbox in Connections.');
  return Promise.resolve({
    subject: { kind: 'account', account: row.id },
    account: row.id,
    risks: [],
    machine: 'host',
    reach: 'own',
    keepsEarlier: true,
    target,
    payload: text,
  });
}

export async function save(p: MailToolParts, a: SaveArgs, ctx: ToolContext): Promise<ToolResult> {
  const { approved, key } = ctx;
  if (!approved || !key) throw new EffectNotApplied('Choose a draft to save.');
  const check = () => {
    requireGoing(ctx);
    const item = selected(p, a, ctx);
    if (
      !sameJson(item.target, approved.target) ||
      !item.text.equals(approved.payload) ||
      !p.changes.isAllowed(item.row)
    )
      throw new EffectNotApplied('The draft or account changed.');
    return item;
  };
  const { places, row, mail, target, text } = check();
  await places.sender.saveDraft(
    places,
    row,
    String(target['signIn']),
    mail,
    { key, text },
    ctx.signal,
    check,
  );
  return {
    content: [{ type: 'text', text: 'Saved in Drafts. Nothing was sent.' }],
    origin: 'system',
    labels: { ...readLabels(ctx.space, [row.id]), untrusted: false },
    receipt: { level: 'submitted', ref: { draftId: a.draftId, rev: a.rev }, at: ctx.clock.now() },
  };
}
