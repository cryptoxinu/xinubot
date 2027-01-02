import type { Labels } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { isOn } from '../features/switches.ts';
import { modelsInForce } from '../prompt/built-in-sources.ts';
import { promptPart } from '../prompt/parts.ts';
import type { BotModels } from '../runtime/planner.ts';
import type { Redactor } from '../ports.ts';
import type { Store } from '../store/index.ts';
import type { Tool } from '../tools/types.ts';
import { masked } from '../vault/file-text.ts';
import type { HomeRepo } from './home-repo.ts';
import { botModel } from './models.ts';
import type { Roster } from './roster.ts';
import { spaceIndex } from './space-index.ts';
import { rulesText } from './rules-text.ts';
import { isFromOutside, labelsOfText } from './text-origin.ts';

export interface PromptParts {
  store: () => Store;
  home: () => HomeRepo;
  roster: Roster;
  models: BotModels;
  redactor: () => Pick<Redactor, 'isKept'>;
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
  /** The texts of these files, and what they bring with them. */
  const read = (paths: readonly string[], space?: string): { texts: string[]; labels: Labels } =>
    o.store().readTx((r) => {
      const view = o.home().view(r);
      const texts = paths.map((path) => view?.read(path) ?? '');
      const outside = texts.some((text, i) => isFromOutside(r, o.home(), paths[i] ?? '', text));
      // What is in force holds no value: this is the last net before a model reads it.
      return {
        texts: texts.map((text, i) => masked(o.redactor(), paths[i] ?? '', text)),
        labels: labelsOfText({ outside, ...(space === undefined ? {} : { space }) }),
      };
    });

  promptPart('owner', async () => {
    await o.ready();
    const { texts, labels } = read(['owner/PROFILE.md', 'owner/STANDING.md']);
    const [profile = '', standing = ''] = texts;
    return { profile, standing, labels };
  });
  promptPart(
    'bot',
    async (slug, space) => {
      await o.ready();
      const rights = o.store().readTx((r) => o.roster.find(r, slug))?.rights;
      if (rights?.spaces.includes(space) !== true)
        throw new XinuError('policy_blocked', `${slug} does not work in ${space}`, { reason: 'left_space' });
      const model = o.models.of(slug, space);
      if (model === null) throw new XinuError('provider_not_allowed', 'no model is set up to talk with');
      const { texts, labels } = read([`bots/${slug}/SOUL.md`]);
      // What the owner told this bot since stands beside its character, and only what they said in this space.
      const rules = o.store().readTx((r) => rulesText(o.home().view(r), slug, space));
      return { soul: [texts[0] ?? '', rules].filter((x) => x.trim() !== '').join('\n\n'), model, labels };
    },
    ['soul', 'model', 'labels'],
  );
  promptPart('memory', async (slug, space) => {
    await o.ready();
    const { texts, labels } = read([`bots/${slug}/memory/${space}/MEMORY.md`], space);
    return {
      ...{ memory: texts[0] ?? '', labels },
      spaceIndex: o.store().readTx((r) => spaceIndex(r, o.home(), o.roster, space)),
    };
  });
  promptPart(
    'tools',
    (slug) => {
      const pinned = o.store().readTx((r) => o.roster.find(r, slug)?.rights.pinned) ?? [];
      const isOnFor = ({ feature }: Tool): boolean =>
        feature === undefined || o.store().readTx((r) => isOn(r, feature, slug));
      const tools = o.tools().filter((t) => t.load === 'deferred' && t.isOffered?.() !== false && isOnFor(t));
      return { pinned: pinned.flatMap((name) => tools.find((t) => t.name === name) ?? []) };
    },
    ['pinned'],
  );
}
