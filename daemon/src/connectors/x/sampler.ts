import { XinuError } from '../../errors.ts';
import type { SampleSource } from '../../voices/ports.ts';
import type { DraftingParts } from './drafting.ts';
import { whoOf, xRow } from './index.ts';
import { isMine } from './seen.ts';

/** One page on the owner's request. The importer offers examples only for a configured public voice. */
export const xSamples =
  ({ store, x, mask }: Pick<DraftingParts, 'store' | 'x' | 'mask'>): SampleSource =>
  async ({ id }, { since, limit }) => {
    const { row, by } = store().readTx((r) => {
      const row = xRow(r, id);
      // Like the look after a restore, charge the last piece of work on the account.
      const work = r
        .prepare(
          'SELECT run_id, id FROM drafts WHERE account_id = ? ORDER BY created_at DESC, id DESC LIMIT 1',
        )
        .get([id]);
      if (work === undefined)
        throw new XinuError('unsupported', 'make a draft on this X account before importing its posts');
      return { row, by: { runId: String(work['run_id']), stepId: String(work['id']) } };
    });
    const me = whoOf(row);
    if (me === null) throw new XinuError('needs_sign_in', 'sign in to X first');
    const posts = await x.mine(row, Math.min(limit, 50), { by, beside: true });
    const items = posts.flatMap((post) => {
      if (
        !isMine(post, me) ||
        post.at === null ||
        post.at < since ||
        post.quotes !== undefined ||
        post.repost
      )
        return [];
      const { text, all } = mask(post.text);
      if (all > 0) return [];
      return [
        {
          text,
          at: post.at,
          conversation: `x:${id}:${post.conversationId}`,
          reply: post.answers !== undefined,
        },
      ];
    });
    return items.length === 0 ? [] : [{ space: row.space, channel: 'x', audience: 'public', items }];
  };
