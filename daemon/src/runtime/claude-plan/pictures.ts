import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import { PER_REQUEST, type PicturePlace, type Pictures, type PlacedPicture } from '../../pictures/types.ts';

export interface PlanPicture {
  base64: string;
  mediaType: string;
}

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
  const admitted = await p.pictures.admit(all, at, signal);
  const wanted = all.map(({ blob }) => blob).filter((blob) => admitted.has(blob));
  for (const blob of wanted.slice(PER_REQUEST)) p.pictures.described(blob, at, { state: 'words' });
  for (const blob of p.pictures.claim(wanted.slice(0, PER_REQUEST), at, 'turn'))
    try {
      const { bytes, mediaType } = await p.pictures.open(blob);
      seen.set(blob, { base64: Buffer.from(bytes).toString('base64'), mediaType });
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      p.log.error('claude_plan.picture', e, { blob });
    }
  return seen;
}
