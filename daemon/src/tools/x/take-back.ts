import type { Labels } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import type { Claims } from '../../connectors/x/claims.ts';
import type { XPost } from '../../connectors/x/api.ts';
import { whoOf, xRow } from '../../connectors/x/index.ts';
import type { Meter } from '../../connectors/x/meter.ts';
import { DELETION_UP_TO } from '../../connectors/x/prices.ts';
import { XUnsure } from '../../connectors/x/refusals.ts';
import { isMine, newestOf } from '../../connectors/x/seen.ts';
import { EffectNotApplied } from '../../engine/types.ts';
import { ownerZone } from '../../engine/zone.ts';
import { Unlogged, XinuError } from '../../errors.ts';
import type { Tx } from '../../store/index.ts';
import { momentIn } from '../../voices/thread-flags.ts';
import { ours, readLabels, underOf, whyNot } from '../account-answers.ts';
import { requireGoing } from '../limits.ts';
import { CannotDo } from '../outcome.ts';
import type { ActionFacts, ToolContext, ToolResult } from '../types.ts';
import { type XReadParts, accountIn } from './read.ts';

// Deleting a post of the owner (rule 9 of L44), however old and wherever it was written, after a yes to this very post.

export const DELETE_OWN = 'delete_own';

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
/** The post as X has it now, when it is the owner's and still there. */
async function find(p: TakeBackParts, a: Account, postId: string, ctx: ToolContext): Promise<XPost> {
  if (p.store().readTx((r) => p.claims.madeHere(r, a.id, postId)?.isTakenBack) === true)
    throw new XinuError('conflict', 'this post was taken back already');
  try {
    const by = { by: { runId: ctx.runId, stepId: ctx.stepId } };
    const read = (id: string): Promise<XPost> => p.x.look(a, id, by, underOf(p, a, ctx));
    const first = await read(postId);
    // The owner sees the words that stand there, and not those of before a correction.
    const post = newestOf(first) === first.id ? first : await read(newestOf(first));
    if (isMine(post, { id: whoOf(a)?.id ?? '' })) return post;
  } catch (e) {
    if (ctx.signal.aborted || (e instanceof XinuError && e.code === 'not_found')) throw e;
    const code = e instanceof XinuError ? e.code : 'tool_failed';
    throw new Unlogged(code, `${whyNot(p, a, e)}. The post stands`);
  }
  throw new CannotDo('not_yours');
}
function cardText(p: TakeBackParts, a: Account, post: XPost, t: Target): string {
  return [
    'Delete this post on X',
    `It says:\n${p.mask(post.text).text.replaceAll(/^/gm, '    ')}`,
    `On your account:\n    ${a.label}`,
    ...(post.at === null ? [] : [`Posted ${momentIn(post.at, p.store().readTx(ownerZone))}.`]),
    'Others may have seen it, and likes and answers go with it. Nothing brings it back.',
    ...(t.upToMicro === null
      ? []
      : ['X does not say what it charges for this. Your yes accepts up to 1 cent each time.']),
  ].join('\n');
}

export async function takeBackFacts(
  p: TakeBackParts,
  a: TakeBackArgs,
  ctx: ToolContext,
): Promise<ActionFacts> {
  const account = accountIn(p, a.account, ctx.space);
  if (account === null) throw new CannotDo('no_account');
  const post = await find(p, account, a.postId, ctx);
  // X does not say plainly what it takes for this. The first yes accepts so much, until a bill shows it.
  const target: Target = {
    account: account.id,
    postId: post.id,
    upToMicro: isPriced(p) ? null : DELETION_UP_TO,
  };
  return {
    ...{ subject: { kind: 'account', account: account.id }, account: account.id, machine: 'host' },
    ...{ risks: ['permanent_delete'], target: { ...target } },
    payload: new TextEncoder().encode(cardText(p, account, post, target)),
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
