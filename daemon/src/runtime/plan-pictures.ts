import type { RunContext } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { ContextPolicy, ModelRef, Skipped } from '../models/types.ts';
import type { PicturePlace, Pictures, PlacedPicture } from '../pictures/types.ts';
import type { Entry } from './history.ts';
import type { PictureReader } from './picture-reader.ts';
import { picturesIn } from './pictures.ts';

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

/** What others have made of the pictures of a turn before a plan answers. */
export interface ReadForPlan {
  /** Whom the owner chose for pictures and who cannot look. Null: no such choice, or the plan's own model is it. */
  passed: Skipped[] | null;
  /** For a model that sees none: those that it answers about from their words. */
  told: ReadonlySet<string>;
}

/**
 * Has other models look at the pictures of a turn, and their words stand there when the plan answers. The rule is one for
 * every plan (L48, rule 15), as for a model that the daemon asks itself:
 *
 * - The model of the plan sees pictures: only whom the owner chose for them looks before it. What they did not see is left
 *   for the plan.
 * - It sees none: whoever can looks for it. When nobody can, the note says why and who could, and the owner is told.
 *
 * The bot can be given another agent while the pictures are made ready. Whom it may not ask by then looks at none (R-736).
 */
export async function readForPlan(
  p: { pictures: Pictures; look: PictureReader['look'] },
  o: {
    ctx: RunContext;
    sessionId: string;
    place: PicturePlace;
    entries: readonly Entry[];
    policy: ContextPolicy;
    /** The model of the plan, and whether it sees pictures. */
    answering: ModelRef;
    sees: boolean;
    /** The owner named the model of the plan for this answer, so nobody looks for it. */
    isAlone: boolean;
    /** Why a model may not be asked for this bot any more. */
    astray: ((ref: ModelRef) => string | null) | undefined;
    signal: AbortSignal;
  },
): Promise<ReadForPlan> {
  const { ctx, sessionId, place, entries, policy, answering, sees, isAlone, astray, signal } = o;
  const { pictures } = p;
  const all = picturesIn(entries);
  const told = new Set(sees ? [] : all.map(({ blob }) => blob));
  if (all.length === 0) return { passed: null, told };
  const at = { ...place, bot: ctx.run.bot };
  const chosen = sees && !isAlone ? pictures.chosen(policy, at, answering) : null;
  if (sees && chosen === null) return { passed: null, told };
  const blobs = await unseen(pictures, all, place, signal);
  const passed = chosen?.passed ?? null;
  if (blobs.length === 0 || signal.aborted) return { passed, told };
  const nobody = { none: 'no_model' as const };
  const found = chosen?.chain ?? (isAlone ? nobody : await pictures.seeing(policy, at));
  const open = 'none' in found ? found : found.filter((ref) => (astray?.(ref) ?? null) === null);
  // For a plan that sees them itself nobody has to. Else its note says that nobody has.
  const chain = !sees && !('none' in open) && open.length === 0 ? nobody : open;
  if ('none' in chain) for (const blob of blobs) pictures.described(blob, place, { state: chain.none });
  else if (chain.length > 0)
    // Whoever was chosen was meant to, and the note of a picture says who looked for a model that sees none.
    await p.look(pictures, {
      ...{ ctx, sessionId, place, blobs, entries, chain, astray },
      answered: () => undefined,
    });
  return { passed, told };
}
