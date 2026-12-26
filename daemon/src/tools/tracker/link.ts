import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { SheetLinks } from '../../sheet-links/follow.ts';
import type { Tx } from '../../store/index.ts';
import { findCollection } from '../../trackers/rows.ts';
import { askedBy } from '../../trackers/said.ts';
import { requireRight, requireSight } from '../../trackers/store.ts';
import type { ToolContext } from '../types.ts';

/** How somebody says that a list is to stay as their sheet is, in the languages that the apps are used in most. */
const IN_STEP =
  /\b(?:in step|in sync|sync\w*|synchron\w*|follow\w*|keep\w*|kept|up to date|up-to-date|mirror\w*|automatic\w*|folg\w*|halt\w*|aktuell\w*|abgleich\w*|automatisch|mantén|mantener|sincroniz\w*|sigue|synchronis\w*|garde\w*|suis|suivre|aggiorna\w*|segui\w*|tieni)(?!\p{L})/iu;

/** The words of the owner in the messages that a run answers, and nothing that was pasted or that a bot said. */
const wordsFor = (r: Reader, runId: string): string =>
  askedBy(r, runId)
    .flatMap((m) => (m.isTheirs ? [m.words] : []))
    .join('\n');

/** Rule 12 waits for the edit of a workbook, so the bot is told what it can answer to "both ways". */
const ONE_WAY =
  'Only from the sheet into the tracker. What is changed in the tracker is not written into the sheet yet.';

/** Rule 1: the owner says once that a tracker stays in step with the sheet that it was filled from. */
export function follow(
  t: Tx,
  links: SheetLinks,
  slug: string,
  ctx: ToolContext,
): { says: string; goes: string } {
  requireWriter(t, slug, ctx);
  if (!IN_STEP.test(wordsFor(t, ctx.runId)))
    throw new XinuError(
      'policy_blocked',
      'only the owner says that a tracker follows a sheet. Ask them, and they can answer "keep it in step"',
      { reason: 'not_said' },
    );
  const { says } = links.follow(t, {
    ...{ space: ctx.space, collection: slug, threadId: ctx.threadId, by: ctx.runId },
  });
  return { says, goes: ONE_WAY };
}

/** Rule 10: it ends when they say so, and the rows stay. */
export function unfollow(t: Tx, links: SheetLinks, slug: string, ctx: ToolContext): { says: string } {
  requireWriter(t, slug, ctx);
  if (wordsFor(t, ctx.runId).trim() === '')
    throw new XinuError('policy_blocked', 'only the owner ends this', { reason: 'not_said' });
  if (!links.stop(t, { space: ctx.space, collection: slug }))
    throw new XinuError('conflict', 'this tracker follows no sheet', { reason: 'not_followed' });
  return { says: 'It does not follow the sheet any more. The rows stay as they are.' };
}

function requireWriter(t: Tx, slug: string, ctx: ToolContext): void {
  const c = requireSight(t, findCollection(t, ctx.space, slug), slug, ctx.bot);
  requireRight(t, c, ctx.bot);
}
