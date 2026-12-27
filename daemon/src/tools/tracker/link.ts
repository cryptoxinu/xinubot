import type { NamedReaders } from '../../connections/files/types.ts';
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

/** That what is changed in the tracker is to be written into the sheet, too (rule 12). */
const BOTH_WAYS =
  /\b(?:(?:both|either) (?:ways?|directions?|sides)|two[- ]way|back into the (?:sheet|file|list)|in beide richtungen|beidseitig|en (?:ambas|las dos) direcciones|en ambos sentidos|dans les deux sens|in entrambe le direzioni|nos dois sentidos)(?!\p{L})/iu;
/** And that it is not any more. */
const BACK_TO_ONE =
  /\b(?:one[- ]way|(?:only|just) (?:from the sheet|one way)|not (?:both|two)[- ]ways?|nur (?:aus|von) der (?:tabelle|liste)|in eine richtung)(?!\p{L})/iu;
const isWorkbook = (file: string): boolean => /\.xls[a-z]?$/i.test(file);

/** For the bot, so that it can answer what goes where. */
const GOES = {
  in: 'Only from the sheet into the tracker. What is changed in the tracker is written into the sheet once the owner says "both ways".',
  both: 'Both ways. What is changed in the tracker alone is written into its cell within minutes, each time with an Undo. Not written: new and removed rows, names, times of day, a cell with a formula, and what came from outside, as from a mail.',
  shared:
    'Only from the sheet into the tracker, as others can open it. What comes from it is not the word of the owner, and what would replace their own waits for them on a card.',
  workbook:
    'Only from the sheet into the tracker. A workbook of Excel in a folder is not changed where it lies yet, so "both ways" needs a CSV file or a sheet of Google.',
};

/**
 * Rule 1: the owner says once that a tracker stays in step with the sheet that it was filled from. `who`: of one that it does
 * not follow because others can open it, those who can now.
 */
export function follow(
  t: Tx,
  links: SheetLinks,
  slug: string,
  ctx: ToolContext,
  who: NamedReaders | null,
): { says: string; goes: string } {
  requireWriter(t, slug, ctx);
  const words = wordsFor(t, ctx.runId);
  const isBoth = BOTH_WAYS.test(words) && !BACK_TO_ONE.test(words);
  if (!isBoth && !IN_STEP.test(words))
    throw new XinuError(
      'policy_blocked',
      'only the owner says that a tracker follows a sheet. Ask them, and they can answer "keep it in step"',
      { reason: 'not_said' },
    );
  const at = { space: ctx.space, collection: slug, threadId: ctx.threadId, by: ctx.runId };
  if (who !== null && typeof who !== 'string') {
    if (who.people.length === 0) return { ...links.follow(t, { ...at, now: 'shut' }), goes: GOES.in };
    return { ...links.ask(t, { ...at, bot: ctx.bot, people: who.people }), goes: GOES.shared };
  }
  const file = links.sheetOf(t, ctx.space, slug);
  const isUnable = file !== null && !file.isOnline && isWorkbook(file.name);
  const goes = isBoth && !isUnable ? 'both' : BACK_TO_ONE.test(words) || isUnable ? 'in' : undefined;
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
