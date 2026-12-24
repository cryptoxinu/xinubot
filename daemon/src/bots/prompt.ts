import { XinuError } from '../errors.ts';
import { modelsInForce } from '../prompt/built-in-sources.ts';
import { promptPart } from '../prompt/parts.ts';
import type { BotModels } from '../runtime/planner.ts';
import type { Store } from '../store/index.ts';
import type { Tool } from '../tools/types.ts';
import type { HomeRepo } from './home-repo.ts';
import { botModel } from './models.ts';
import type { Roster } from './roster.ts';
import { spaceIndex } from './space-index.ts';

export interface PromptParts {
  store: () => Store;
  home: () => HomeRepo;
  roster: Roster;
  models: BotModels;
  tools: () => Tool[];
  /** Waits until the first commit is there. */
  ready: () => Promise<unknown>;
}

/** What a bot has to talk with in a space: its file, then the entries of that space (rule 34). */
export const modelsOf = (o: Pick<PromptParts, 'store' | 'roster'>): BotModels => ({
  of(slug, space) {
    const file = o.store().readTx((r) => o.roster.find(r, slug)?.file);
    return botModel(file?.model ?? { fallback: [] }, modelsInForce(o.store(), space));
  },
});

/** The parts of a prompt that stand in `home/`. In `wire` only. Each reads the commit in force and never the disk. */
export function promptParts(o: PromptParts): void {
  const read = (path: string): string => o.store().readTx((r) => o.home().view(r)?.read(path)) ?? '';

  promptPart('owner', async () => {
    await o.ready();
    return { profile: read('owner/PROFILE.md'), standing: read('owner/STANDING.md') };
  });
  promptPart(
    'bot',
    async (slug, space) => {
      await o.ready();
      const model = o.models.of(slug, space);
      if (model === null) throw new XinuError('provider_not_allowed', 'no model is set up to talk with');
      return { soul: read(`bots/${slug}/SOUL.md`), model };
    },
    ['soul', 'model'],
  );
  promptPart('memory', async (slug, space) => {
    await o.ready();
    return {
      memory: read(`bots/${slug}/memory/${space}/MEMORY.md`),
      spaceIndex: o.store().readTx((r) => spaceIndex(r, o.roster, space)),
    };
  });
  promptPart(
    'tools',
    (slug) => {
      const pinned = o.store().readTx((r) => o.roster.find(r, slug)?.rights.pinned) ?? [];
      const tools = o.tools().filter((t) => t.load === 'deferred');
      return { pinned: pinned.flatMap((name) => tools.find((t) => t.name === name) ?? []) };
    },
    ['pinned'],
  );
}
