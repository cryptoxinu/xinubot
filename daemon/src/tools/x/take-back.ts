import type { Labels } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import type { Claims } from '../../connectors/x/claims.ts';
import { xRow } from '../../connectors/x/index.ts';
import { mustBeLooked } from '../../connectors/x/looked.ts';
import type { Meter } from '../../connectors/x/meter.ts';
import { DELETION_UP_TO } from '../../connectors/x/prices.ts';
import { XUnsure } from '../../connectors/x/refusals.ts';
import { type Reader, isBlanked, readAction } from '../../engine/rows.ts';
import { EffectNotApplied } from '../../engine/types.ts';
import { ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import type { Tx } from '../../store/index.ts';
import { momentIn } from '../../voices/thread-flags.ts';
import { ours, readLabels, underOf, whyNot } from '../account-answers.ts';
import { requireGoing } from '../limits.ts';
import { CannotDo } from '../outcome.ts';
import type { ActionFacts, ToolContext, ToolResult } from '../types.ts';
import { type XReadParts, accountIn } from './read.ts';

// Taking a post back (rule 9 of L44): one that went out from here, for an hour, after a yes to this very post.

export const DELETE_OWN = 'delete_own';
const MAY_FOR_MS = 60 * 60_000;

export interface TakeBackParts extends XReadParts {
  claims: Claims;
  meter: Meter;
  /** Writes down that the owner takes "up to a cent" for it. */
  acceptPrice: (t: Tx, actionId: string) => void;
}
export interface TakeBackArgs {
  account?: string;
  postId: string;
}
interface Target {
  account: string;
  postId: string;
  /** The action that made it. */
  made: string;
  postedAt: number;
  /** What the owner accepts for it with their yes, where nobody has said the price. */
  upToMicro: number | null;
}

function isPriced({ meter }: TakeBackParts): boolean {
  try {
    meter.most({ op: DELETE_OWN });
    return true;
  } catch (e) {
    if (e instanceof XinuError && e.code === 'price_unknown') return false;
    throw e;
  }
}
/** The post as our own record has it, when rule 9 lets it be taken back now. */
function find(p: TakeBackParts, a: Account, postId: string, now: number): Target {
  return p.store().readTx((r) => {
    mustBeLooked(r, a.id);
    const made = p.claims.madeHere(r, a.id, postId);
    if (made === null) throw new CannotDo('not_from_here');
    if (made.isTakenBack) throw new XinuError('conflict', 'this post was taken back already');
    if (now - made.at >= MAY_FOR_MS) throw new CannotDo('too_late');
    return {
      ...{ account: a.id, postId, made: made.actionId, postedAt: made.at },
      // X does not say plainly what it takes for this. The first yes accepts so much, until a bill shows it.
      upToMicro: isPriced(p) ? null : DELETION_UP_TO,
    };
  });
}
/** Null: its words were deleted here. */
function textOf(r: Reader, ctx: ToolContext, actionId: string): string | null {
  const a = readAction(r, actionId);
  const bytes = isBlanked(a) ? null : ctx.blobs.readNow(a.payloadBlob);
  return bytes === null ? null : new TextDecoder().decode(bytes);
}
function cardText(p: TakeBackParts, a: Account, t: Target, ctx: ToolContext): string {
  return p.store().readTx((r) => {
    const text = textOf(r, ctx, t.made);
    return [
      'Take this post on X back',
      text === null
        ? 'Its words were deleted here, so look at it on X first.'
        : `It says:\n${text.replaceAll(/^/gm, '    ')}`,
      `On your account:\n    ${a.label}`,
      `Posted ${momentIn(t.postedAt, ownerZone(r))}.`,
      'Others may have seen it, and likes and answers go with it.',
      ...(t.upToMicro === null
        ? []
        : ['X does not say what it charges for this. Your yes accepts up to 1 cent each time.']),
    ].join('\n');
  });
}

export function takeBackFacts(p: TakeBackParts, a: TakeBackArgs, ctx: ToolContext): ActionFacts {
  const account = accountIn(p, a.account, ctx.space);
  if (account === null) throw new CannotDo('no_account');
  const target = find(p, account, a.postId, ctx.clock.now());
  return {
    ...{ subject: { kind: 'account', account: account.id }, risks: [], account: account.id, machine: 'host' },
    target: { ...target },
    payload: new TextEncoder().encode(cardText(p, account, target, ctx)),
  };
}

export async function takeBack(p: TakeBackParts, ctx: ToolContext): Promise<ToolResult> {
  // Only what the owner has seen is carried out, whatever the call says.
  if (ctx.approved === undefined) throw new XinuError('policy_blocked', 'the owner has not been asked');
  const seen = ctx.approved.target as unknown as Target;
  const labels: Labels = { ...readLabels(ctx.space, [seen.account]), untrusted: false };
  const no = (text: string): ToolResult => ({ ...ours(text), applied: false, labels });
  const { account, postId } = seen;
  const row = p.store().readTx((r) => xRow(r, account, ctx.space));
  try {
    const now = find(p, row, postId, ctx.clock.now());
    if (now.made !== seen.made) return no('This is not the post that the owner said yes to, so it stands.');
  } catch (e) {
    if (e instanceof CannotDo)
      return no('The hour in which a post is taken back from here is over. It stands.');
    if (e instanceof XinuError) return no(`${e.message}. Nothing was asked of X.`);
    throw e;
  }
  if (seen.upToMicro !== null && !isPriced(p))
    p.store().tx((t) => {
      p.acceptPrice(t, ctx.key ?? ctx.stepId);
    });
  try {
    const by = { by: { runId: ctx.runId, stepId: ctx.stepId } };
    await p.x.at(
      row,
      (c) => {
        requireGoing(ctx);
        return p.x.api.takeBack(c, postId, by);
      },
      underOf(p, row, ctx),
    );
  } catch (e) {
    if (e instanceof XUnsure) {
      const because = 'nobody knows whether X has taken the post back. The owner can look at it there';
      throw new XinuError('tool_failed', because, { applied: 'unknown', because });
    }
    if (e instanceof EffectNotApplied) return no('X could not be reached, so the post stands.');
    if (e instanceof XinuError && e.code === 'not_found') return no('There is no such post on X any more.');
    if (ctx.signal.aborted) throw e;
    return no(`${whyNot(p, row, e)}. The post stands.`);
  }
  return ctx.commit((t) => {
    p.claims.takenBack(t, account, postId, ctx.clock.now());
    return {
      ...{ content: [{ type: 'text', text: 'The post was taken back. Others may have seen it.' }] },
      ...{ origin: 'system', labels },
      receipt: { level: 'submitted', ref: { postId }, at: ctx.clock.now() },
    };
  });
}
