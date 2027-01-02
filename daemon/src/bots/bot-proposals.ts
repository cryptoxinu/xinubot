import type { Json, Labels, Origin } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { readBot } from './bot-file.ts';
import { spacesOfFiles } from './file-spaces.ts';
import { shownDiff } from './long-diff.ts';
import { type Makers, type NewBot, makeBot, newFrom, requireNew, shortOfNew, textOfNew } from './new-bot.ts';
import type { ProposalApplier, Proposals } from './proposals.ts';
import type { Skipped } from './recipe.ts';
import type { FromStarter } from './shipped.ts';

/** A bot that came by a link or a file of `bots/share/`, and which wish of which device brought it. */
export interface FromShare {
  deviceId: string;
  wish: string;
}
/** Asks for a bot that came as a recipe. The owner reads all of its folder, and signs that. */
export function queueRecipe(
  t: Tx,
  o: Makers & { proposals: () => Proposals },
  r: {
    bot: NewBot;
    spaces: readonly string[];
    skipped: readonly Skipped[];
    /** The file that it came as. One that was shared is kept nowhere. */
    from: { blob: string } | FromShare;
  },
): string {
  requireNew(t, o, r.bot);
  const labels: Labels = {
    ...{ spaces: [], private: false, untrusted: true, privateSources: [] },
  };
  const text = textOfNew(r.bot);
  const { name } = readBot(r.bot.files.find((f) => f.path.endsWith('/BOT.yaml'))?.text ?? '').file;
  return o.proposals().queue(t, {
    ...{ kind: 'recipe', target: `bots/${r.bot.slug}`, diff: text, short: shortOfNew(r.bot) },
    ...{ origin: 'imported', tainted: true, labels },
    ...('blob' in r.from
      ? { change: { recipeBlob: r.from.blob, text }, same: text }
      : // The owner may want today what they turned down yesterday.
        { change: { text }, same: { text, wish: r.from.wish } }),
    spaces: spacesOfFiles(t, { home: o.home(), roster: o.roster }, r.bot.files, r.spaces),
    source: {
      ...('blob' in r.from
        ? { import: 'recipe', recipeBlob: r.from.blob }
        : { import: 'shared', deviceId: r.from.deviceId }),
      leftOut: r.skipped as unknown as Json,
    },
    oneLine: `${'blob' in r.from ? 'A new bot from a file' : 'A shared bot'}: ${r.bot.slug}, with the name ${name}`,
  });
}

const wordsOf = (p: { origin: Origin; tainted: boolean }): 'owner' | 'untrusted' | 'agent' =>
  p.origin === 'owner' ? 'owner' : p.tainted ? 'untrusted' : 'agent';

/** Makes the bot whose whole text was signed. It asks nothing further (rule 14). */
export const applierOfBots = (kind: 'bot' | 'recipe', o: Makers): ProposalApplier => ({
  kind,
  apply(t, p, { authority, deviceId }) {
    if (authority === undefined) throw new XinuError('needs_approval', 'this needs a signature');
    const change = (p.change ?? {}) as { recipeBlob?: string; text?: string; starter?: FromStarter };
    const { recipeBlob, text = p.diff, starter } = change;
    if (shownDiff(text, shortOfNew(newFrom(text))).diff !== p.diff)
      throw new XinuError('approval_mismatch', 'this is not the bot as it was shown');
    const { body, keyId, signature } = authority;
    const { commit } = makeBot(t, o, {
      ...{ text, signed: { body, keyId, signature, diff: p.diff }, deviceId, proposalId: p.id },
      actor: { kind: 'owner', deviceId },
      origin: kind === 'recipe' || p.origin === 'imported' ? 'imported' : wordsOf(p),
      told: {
        ...(recipeBlob === undefined ? {} : { recipeBlob }),
        ...(starter === undefined ? {} : { starter }),
      },
    });
    return { commit };
  },
});
