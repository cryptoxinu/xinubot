import type { JsonObject, Labels } from '@xinu/proto';
import { stateOf } from '../../connections/rows.ts';
import type { Account } from '../../connections/types.ts';
import { accessOf } from '../../connectors/slack/access.ts';
import { SlackRefused, isRefusal } from '../../connectors/slack/api.ts';
import { type Conversation, slackRow } from '../../connectors/slack/index.ts';
import { atOf } from '../../connectors/slack/types.ts';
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
/** So long after it was posted it can be taken back. Later others have read it and answered. */
const LONGEST_MS = 60 * 60_000;

/** When a bot posted this message with a yes of the owner. Null: it is not one of ours. */
function postedAt(r: Reader, account: string, { channelId, ts }: ChangeArgs): number | null {
  const row = r
    .prepare(
      `SELECT receipt ->> '$.at' AS at FROM actions
       WHERE tool = 'draft_message' AND operation = 'send' AND state = 'confirmed' AND account = ?
         AND target ->> '$.conversation' = ? AND receipt ->> '$.ref.ts' = ? ORDER BY created_at DESC LIMIT 1`,
    )
    .get([account, channelId, ts]);
  // The receipt of a post that was looked for has the time at which it was found, and Slack has that of the post.
  return row === undefined ? null : Math.min(Number(row['at']), atOf(ts));
}
function mustBeOurs(r: Reader, account: string, a: ChangeArgs, now: number): void {
  const at = postedAt(r, account, a);
  if (at === null)
    throw new XinuError('policy_blocked', 'only a message that a bot has posted here can be taken back');
  if (now - at > LONGEST_MS)
    throw new XinuError(
      'policy_blocked',
      'it was posted more than an hour ago, so the owner takes it back in Slack',
    );
}
/** The same is asked before the owner is, and again right before it is done. */
function mustBeAllowed(p: SlackToolParts, account: string, op: ChangeOp, a: ChangeArgs, now: number): void {
  p.store().readTx((r) => {
    const access = accessOf(r, slackRow(r, account), a.channelId);
    if (access === 'none')
      throw new XinuError('policy_blocked', 'the owner has closed this conversation to bots');
    if (op === 'delete_own') mustBeOurs(r, account, a, now);
    else if (access !== 'write')
      throw new XinuError(
        'policy_blocked',
        'bots may not write in this conversation until the owner has sent a first message there',
      );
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
  mustBeAllowed(p, account.id, op, a, ctx.clock.now());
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
            mustBeAllowed(p, id, op, a, ctx.clock.now());
          },
        ),
      underOf(p, account, ctx),
    );
  } catch (e) {
    isThereAlready = op === 'react' && e instanceof SlackRefused && e.error === 'already_reacted';
    if (!isThereAlready) {
      if (!isRefusal(e) && !(e instanceof XinuError && e.code === 'policy_blocked')) throw e;
      const why = e instanceof XinuError ? e.message : 'Slack was not reached';
      throw e instanceof EffectNotApplied ? e : Object.assign(new EffectNotApplied(why), { cause: e });
    }
  }
  const facts = op === 'react' ? { reacted: a.emoji ?? '' } : { deleted: a.ts };
  const labels: Labels = { ...labelsOf(ctx.space, [sourceRef(id, a.channelId)]), untrusted: false };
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
