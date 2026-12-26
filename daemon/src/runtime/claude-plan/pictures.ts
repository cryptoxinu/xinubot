import type { RunContext } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { ModelRef } from '../../models/types.ts';
import type { PicturePlace, Pictures, PlacedPicture } from '../../pictures/types.ts';
import type { Entry } from '../history.ts';
import type { PictureReader } from '../picture-reader.ts';
import { picturesIn } from '../pictures.ts';

export interface PlanPicture {
  base64: string;
  mediaType: string;
}

/**
 * What one request to a plan carries (L48, rule 14): a whole Send, which has 30 files at most. Claude takes a hundred
 * pictures in a request, and above twenty none with a side of more than 2,000 pixels, which no copy has.
 */
const PER_PLAN_REQUEST = 30;

/**
 * The copies of those pictures of a turn that its model has to see (L48, rule 15), within what one request and one day
 * have room for. The others stand there as their notes.
 */
export async function picturesFor(
  p: { pictures: Pictures; log: Logger },
  all: readonly PlacedPicture[],
  at: PicturePlace,
  signal: AbortSignal,
): Promise<Map<string, PlanPicture>> {
  const seen = new Map<string, PlanPicture>();
  if (all.length === 0) return seen;
  const wanted = await unseen(p.pictures, all, at, signal);
  for (const blob of wanted.slice(PER_PLAN_REQUEST)) p.pictures.described(blob, at, { state: 'words' });
  for (const blob of p.pictures.claim(wanted.slice(0, PER_PLAN_REQUEST), at, 'turn'))
    try {
      const { bytes, mediaType } = await p.pictures.open(blob);
      seen.set(blob, { base64: Buffer.from(bytes).toString('base64'), mediaType });
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      p.log.error('claude_plan.picture', e, { blob });
    }
  return seen;
}

/** Those that a model has to see, and that nobody has looked at for this run yet. */
async function unseen(
  pictures: Pictures,
  all: readonly PlacedPicture[],
  at: PicturePlace,
  signal: AbortSignal,
): Promise<string[]> {
  const admitted = await pictures.admit(all, at, signal);
  return all.map(({ blob }) => blob).filter((blob) => admitted.has(blob) && !pictures.isDescribed(blob, at));
}

/**
 * Has the models that the owner chose for pictures look at those of a turn. Their words stand there when the plan
 * answers. What they did not see is left for the plan.
 */
export async function shownToChosen(
  p: { pictures: Pictures; look: PictureReader['look'] },
  o: {
    ctx: RunContext;
    sessionId: string;
    place: PicturePlace;
    entries: readonly Entry[];
    chain: ModelRef[];
    signal: AbortSignal;
  },
): Promise<void> {
  const { ctx, sessionId, place, entries, chain, signal } = o;
  if (chain.length === 0) return;
  const blobs = await unseen(p.pictures, picturesIn(entries), place, signal);
  if (blobs.length === 0 || signal.aborted) return;
  // Whoever was chosen was meant to, so there is nothing to tell of who answered.
  await p.look(p.pictures, {
    ...{ ctx, sessionId, place, blobs, entries, chain },
    answered: () => undefined,
  });
}
