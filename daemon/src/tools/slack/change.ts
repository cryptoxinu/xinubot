import type { JsonObject, Labels } from '@xinu/proto';
import { stateOf } from '../../connections/rows.ts';
import type { Account } from '../../connections/types.ts';
import { accessOf } from '../../connectors/slack/access.ts';
import { SlackRefused, isRefusal } from '../../connectors/slack/api.ts';
import { type Conversation, slackRow } from '../../connectors/slack/index.ts';
import { sourceRef } from '../../connectors/shared/handles.ts';
import type { Reader } from '../../engine/rows.ts';
import { type Action, EffectNotApplied, type LookedUp } from '../../engine/types.ts';
import { Unlogged, XinuError } from '../../errors.ts';
import { readLabels as labelsOf, underOf, whyNot as whyOf } from '../account-answers.ts';
import { argsText } from '../schema.ts';
import type { ActionFacts, ToolContext, ToolResult } from '../types.ts';
import { type SlackToolParts, oneAccount } from './read.ts';

// A reaction, and taking back what a bot has posted (rules 25 and 26). Each is an action of its own, judged and written down.

export type ChangeOp = 'react' | 'delete_own';
export const isChange = (op: string): op is ChangeOp => op === 'react' || op === 'delete_own';
export interface ChangeArgs {
  account?: string;
  channelId: string;
  ts: string;
  emoji?: string;
}

/** Whether a bot posted this message with a yes of the owner. How long ago is no matter: Slack says when it is too late. */
function mustBeOurs(r: Reader, account: string, { channelId, ts }: ChangeArgs): void {
  const row = r
    .prepare(
      `SELECT 1 AS n FROM actions
       WHERE tool = 'draft_message' AND operation = 'send' AND state = 'confirmed' AND account = ?
         AND target ->> '$.conversation' = ? AND receipt ->> '$.ref.ts' = ? LIMIT 1`,
    )
    .get([account, channelId, ts]);
  if (row === undefined)
    throw new XinuError('policy_blocked', 'only a message that a bot has posted here can be taken back');
}
/** The same is asked before the owner is, and again right before it is done. */
function mustBeAllowed(p: SlackToolParts, account: string, op: ChangeOp, a: ChangeArgs): void {
  p.store().readTx((r) => {
    // Where the owner has not posted yet the policy asks them, as for each of these, and nothing is opened by it.
    if (accessOf(r, slackRow(r, account), a.channelId) === 'none')
      throw new XinuError('policy_blocked', 'the owner has closed this conversation to bots');
    if (op === 'delete_own') mustBeOurs(r, account, a);
  });
}

/** Whatever stands in the way is found here, before the owner is asked anything. */
export async function changeFacts(
  p: SlackToolParts,
  op: ChangeOp,
  a: ChangeArgs,
  ctx: ToolContext,
): Promise<ActionFacts> {
  const account = oneAccount(p, a.account, ctx);
  if (account === null) throw new XinuError('not_found', 'no Slack account is connected in this space');
  mustBeAllowed(p, account.id, op, a);
  if (stateOf(account).use !== 'read_write')
    throw new Unlogged(
      'needs_sign_in',
      `more_access_needed: ${account.label} may only be read so far. Go on without it, and say so`,
      { reason: 'more_access_needed' },
    );
  const { of, text, author } = await standing(p, account, a, ctx);
  const { id: conversation } = of;
  return {
    subject: { kind: 'conversation', account: account.id, conversation },
    ...{ risks: [], account: account.id, machine: 'host', reach: 'others' },
    target: {
      ...{ account: account.id, conversation, name: of.name, ts: a.ts, author, text: text.slice(0, 200) },
      ...(op === 'react' ? { emoji: a.emoji ?? '' } : {}),
    },
    payload: new TextEncoder().encode(argsText(a as unknown as JsonObject)),
  };
}
async function standing(
  p: SlackToolParts,
  account: Account,
  a: ChangeArgs,
  ctx: ToolContext,
): Promise<{ of: Conversation; text: string; author: string }> {
  try {
    return await p.slack.at(
      account,
      async (c) => {
        const of = await p.slack.open(c, account, a.channelId);
        const m = await p.slack.message(c, account, of, a.ts);
        if (m === null) throw new XinuError('not_found', 'there is no such message in this conversation');
        return { of, text: m.text, author: m.authorName };
      },
      underOf(p, account, ctx),
    );
  } catch (e) {
    if (ctx.signal.aborted || (e instanceof XinuError && ['not_found', 'policy_blocked'].includes(e.code)))
      throw e;
    const code = e instanceof XinuError ? e.code : 'tool_failed';
    throw new Unlogged(code, `${whyOf(p, account, e)}. Go on without it, and say so`);
  }
}

export async function change(
  p: SlackToolParts,
  op: ChangeOp,
  a: ChangeArgs,
  ctx: ToolContext,
): Promise<ToolResult> {
  const account = oneAccount(p, a.account, ctx);
  if (account === null) throw new EffectNotApplied('no Slack account is connected in this space');
  const { id } = account;
  const labels: Labels = { ...labelsOf(ctx.space, [sourceRef(id, a.channelId)]), untrusted: false };
  let isThereAlready = false;
  try {
    // Not through `at`, which would ask a second time after a new sign-in: a change is asked for once.
    await p.slack.once(
      account,
      (c) =>
        p.slack.api.post(
          ...([c, id] as const),
          op === 'react' ? 'reactions.add' : 'chat.delete',
          op === 'react'
            ? { channel: a.channelId, timestamp: a.ts, name: a.emoji ?? '' }
            : { channel: a.channelId, ts: a.ts },
          () => {
            mustBeAllowed(p, id, op, a);
          },
        ),
      underOf(p, account, ctx),
    );
  } catch (e) {
    isThereAlready = op === 'react' && e instanceof SlackRefused && e.error === 'already_reacted';
    if (!isThereAlready) {
      if (!isRefusal(e) && !(e instanceof XinuError && e.code === 'policy_blocked')) throw e;
      if (e instanceof EffectNotApplied) throw e;
      // It is known that nothing was done, and the owner who ordered it is to hear why.
      const text = `${e instanceof XinuError ? e.message : 'Slack was not reached'}; nothing was done`;
      return { content: [{ type: 'text', text }], origin: 'system', labels, isError: true, applied: false };
    }
  }
  const facts = op === 'react' ? { reacted: a.emoji ?? '' } : { deleted: a.ts };
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({ ...facts, ...(isThereAlready ? { note: 'it was there already' } : {}) }),
      },
    ],
    ...{ origin: 'system', labels },
    receipt: {
      level: isThereAlready ? 'read_back' : 'submitted',
      ref: { channelId: a.channelId, ts: a.ts, ...facts },
      at: ctx.clock.now(),
    },
  };
}

/** Whether the message is gone. It was there when the owner said yes. */
export async function changeLookup(p: SlackToolParts, action: Action): Promise<LookedUp> {
  const row = p.store().readTx((r) => slackRow(r, action.account ?? '', action.space));
  if (row.binding !== action.binding) return 'unknown';
  const { conversation, ts } = action.target as { conversation: string; ts: string };
  const m = await p.slack.at(row, async (c) =>
    p.slack.message(c, row, await p.slack.conversation(c, row, conversation), ts),
  );
  return m === null ? 'applied' : 'not_applied';
}
