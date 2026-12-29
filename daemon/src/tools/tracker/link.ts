import type { NamedReaders } from '../../connections/files/types.ts';
import type { Reader } from '../../engine/rows.ts';
import type { Json } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { SheetLinks } from '../../sheet-links/follow.ts';
import type { Tx } from '../../store/index.ts';
import { findCollection } from '../../trackers/rows.ts';
import { type Order, askedBy } from '../../trackers/said.ts';
import { requireRight, requireSight } from '../../trackers/store.ts';
import type { ToolContext } from '../types.ts';

/** The words of the owner in the messages that a run answers, and nothing that was pasted or that a bot said. */
const wordsFor = (r: Reader, runId: string): string =>
  askedBy(r, runId)
    .flatMap((m) => (m.isTheirs ? [m.words] : []))
    .join('\n');

const isWorkbook = (file: string): boolean => /\.xls[a-z]?$/i.test(file);

/** For the bot, so that it can answer what goes where. */
const GOES = {
  in: 'Only from the sheet into the tracker. What is changed in the tracker is written into the sheet once the owner wants that, with goes: both.',
  both: 'Both ways. What is changed in the tracker alone is written into its cell within minutes, each time with an Undo. Not written: new and removed rows, names, times of day, a cell with a formula, and what came from outside, as from a mail.',
  shared:
    'Only from the sheet into the tracker, as others can open it. What comes from it is not the word of the owner, and what would replace their own waits for them on a card.',
  workbook:
    'Only from the sheet into the tracker. A workbook of Excel in a folder is not changed where it lies yet, so that needs a CSV file or a sheet of Google.',
};

/**
 * Rule 1: the owner says that a tracker stays in step with the sheet that it was filled from. The model has read what they
 * want and says it in `goes`. Code looks that they said it in the message that is answered, as pasted words or a page may ask
 * for the same. For other words they are asked on a card (`orAskThem`).
 * `who`: of a sheet that is not followed because others can open it, those who can now.
 */
export function follow(
  t: Tx,
  links: SheetLinks,
  slug: string,
  ctx: ToolContext,
  w: { who: NamedReaders | null; goes: Json | undefined; order: Order | null },
): { says: string; goes: string } {
  requireWriter(t, slug, ctx);
  const isBoth = w.goes === 'both';
  if (w.order === null)
    throw new XinuError(
      'policy_blocked',
      'only the owner says that a tracker and a sheet stay the same. If they did, call again with said: their whole sentence, exactly as they wrote it. Else leave it',
      { reason: 'not_said' },
    );
  const at = { space: ctx.space, collection: slug, threadId: ctx.threadId, by: ctx.runId };
  const { who } = w;
  if (who !== null && typeof who !== 'string') {
    if (who.people.length === 0) return { ...links.follow(t, { ...at, now: 'shut' }), goes: GOES.in };
    return { ...links.ask(t, { ...at, bot: ctx.bot, people: who.people }), goes: GOES.shared };
  }
  const file = links.sheetOf(t, ctx.space, slug);
  const isUnable = file !== null && !file.isOnline && isWorkbook(file.name);
  const goes = isBoth && !isUnable ? 'both' : w.goes === 'in' || isUnable ? 'in' : undefined;
  const { says } = links.follow(t, { ...at, ...(goes === undefined ? {} : { goes }) });
  const now = links.of(t, ctx.space, slug)?.goes ?? 'in';
  return { says, goes: isBoth && isUnable ? GOES.workbook : GOES[now] };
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
