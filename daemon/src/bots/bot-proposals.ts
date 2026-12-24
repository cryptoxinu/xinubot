import type { Json, Labels } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { type Makers, type NewBot, makeBot, requireNew, textOfNew } from './new-bot.ts';
import type { ProposalApplier, Proposals } from './proposals.ts';
import type { Skipped } from './recipe.ts';

/** Asks for a bot that came as a recipe. The owner reads all of its folder, and signs that. */
export function queueRecipe(
  t: Tx,
  o: Makers & { proposals: () => Proposals },
  r: { bot: NewBot; blob: string; skipped: readonly Skipped[] },
): string {
  requireNew(t, o, r.bot);
  const labels: Labels = {
    ...{ spaces: [], private: false, untrusted: true, privateSources: [] },
  };
  return o.proposals().queue(t, {
    ...{ kind: 'recipe', target: `bots/${r.bot.slug}`, diff: textOfNew(r.bot), origin: 'imported' },
    ...{ change: { recipeBlob: r.blob }, same: textOfNew(r.bot), tainted: true, labels },
    source: { import: 'recipe', recipeBlob: r.blob, leftOut: r.skipped as unknown as Json },
    oneLine: `A new bot from a file: ${r.bot.slug}`,
  });
}

/** Makes the bot whose whole text was signed. It asks nothing further (rule 14). */
export const applierOfBots = (kind: 'bot' | 'recipe', o: Makers): ProposalApplier => ({
  kind,
  apply(t, p, { authority, deviceId }) {
    if (authority === undefined) throw new XinuError('needs_approval', 'this needs a signature');
    const change = p.change as { recipeBlob?: string } | null;
    const { body, keyId, signature } = authority;
    const { commit } = makeBot(t, o, {
      ...{ text: p.diff, signed: { body, keyId, signature }, deviceId, proposalId: p.id },
      actor: { kind: 'owner', deviceId },
      origin: kind === 'recipe' ? 'imported' : p.tainted ? 'untrusted' : 'agent',
      ...(change?.recipeBlob === undefined ? {} : { told: { recipeBlob: change.recipeBlob } }),
    });
    return { commit };
  },
});
