import type { JsonObject } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import type { XPost } from '../../connectors/x/api.ts';
import { type XConnector, whoOf, xAccounts, xRow } from '../../connectors/x/index.ts';
import type { MaskSecrets } from '../../connectors/shared/mask.ts';
import { XinuError } from '../../errors.ts';
import type { Store } from '../../store/index.ts';
import { bounded, noAccount, notGiven, readAnswer, readLabels, underOf } from '../account-answers.ts';
import type { ToolContext, ToolResult } from '../types.ts';

export interface XReadParts {
  store: () => Store;
  x: XConnector;
  mask: MaskSecrets;
}
export interface MineArgs {
  account?: string;
  limit?: number;
}
export interface RepliesArgs extends MineArgs {
  postId?: string;
  names?: boolean;
}
export interface ConversationArgs extends RepliesArgs {
  postId: string;
}
const USUAL = 20;

/** The one account that is meant. With several of them the bot has to say which. */
export function accountIn(
  p: Pick<XReadParts, 'store'>,
  id: string | undefined,
  space: string,
): Account | null {
  return p.store().readTx((r) => {
    if (id !== undefined) return xRow(r, id, space);
    const all = xAccounts(r, space).filter((a) => whoOf(a) !== null);
    if (all.length > 1)
      throw new XinuError('ambiguous_target', 'There are several X accounts. Name one by its id', {
        accounts: all.map((a) => ({ id: a.id, label: a.label })),
      });
    return all[0] ?? null;
  });
}

export async function read(
  p: XReadParts,
  op: string,
  args: MineArgs & Partial<ConversationArgs>,
  ctx: ToolContext,
): Promise<ToolResult> {
  const account = accountIn(p, args.account, ctx.space);
  if (account === null || whoOf(account) === null) return noAccount();
  const [limit, names] = [args.limit ?? USUAL, args.names ?? false];
  const by = { by: { runId: ctx.runId, stepId: ctx.stepId } };
  const under = underOf(p, account, ctx);
  try {
    if (op === 'conversation') {
      const { post, others } = await p.x.conversation(
        account,
        { postId: args.postId ?? '', limit, names },
        by,
        under,
      );
      return answer(p, account, ctx, [post, ...others], {
        note: 'X shows no more than the last seven days of a conversation here.',
      });
    }
    if (op === 'mine') return answer(p, account, ctx, await p.x.mine(account, limit, by, under), {});
    const { postId } = args;
    const found = await p.x.naming(
      account,
      { limit, names, ...(postId === undefined ? {} : { to: postId }) },
      by,
      under,
    );
    return answer(p, account, ctx, found, {
      ...(postId === undefined
        ? {}
        : { note: `Only among the newest ${limit} posts that name the account.` }),
    });
  } catch (error) {
    if (ctx.signal.aborted) throw error;
    return notGiven(p, { account, error }, ctx);
  }
}

/** The facts first, and each text in a block of its own: every post is text from outside, the owner's own posts too. */
function answer(
  p: XReadParts,
  a: Account,
  ctx: ToolContext,
  posts: readonly XPost[],
  more: JsonObject,
): ToolResult {
  const me = whoOf(a);
  const facts = posts.map((x, i): JsonObject => ({
    postId: x.id,
    ...(x.at === null ? {} : { at: new Date(x.at).toISOString() }),
    isYours: x.authorId === me?.id,
    ...(x.author === undefined ? {} : { author: `@${x.author}` }),
    ...(x.answers === undefined ? {} : { answers: x.answers }),
    ...(x.quotes === undefined ? {} : { quotes: x.quotes }),
    // Only such a post can be answered by a program.
    namesYou: x.named.some((n) => n.id === me?.id),
    // The first block is that of the facts.
    textBlock: i + 2,
  }));
  return readAnswer(
    { account: a.id, posts: facts, ...more },
    posts.map((x) => bounded(`post ${x.id}`, 'a post on X', p.mask(x.text).text)),
    readLabels(ctx.space, [a.id]),
  );
}
