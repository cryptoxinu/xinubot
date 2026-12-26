import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Called } from '../../src/tools/types.ts';
import { said } from './core-tools.ts';
import type { AtWork } from './engine-start.ts';
import { type SkillsTest, skillsStart } from './skills-start.ts';

export const SOUL = 'Trips finds trains and compares them.\n\nGive the source of each price.\n';
export const OPENING = 'Say what you do for them, and ask for the dates of the next conference.';

/** A draft as the designer writes it, with these parts in place of its own. */
export const draft = (more: JsonObject = {}, profile: JsonObject = {}): JsonObject => ({
  schemaVersion: 1,
  profile: { name: 'Trips', role: 'Finds and compares trips', soul: SOUL, ...profile },
  memory: { core: 'The owner goes by train.\n', notes: [] },
  ...{ skills: [], automations: [], plugins: [], gettingStarted: OPENING },
  tools: ['files_write.write'],
  ...more,
});
/** Work that the draft names, which asks nobody before the owner has turned it on. */
export const routine = (slug: string, more: JsonObject = {}): JsonObject => ({
  slug,
  automation: {
    ...{ slug, name: 'New dates', why: 'Which date matters has to be judged.', priority: 'normal' },
    ...{ prompt: 'Look for new dates.', tools: ['memory'], missed: 'run_once', model: 'background' },
    budget: { perRunMicro: 100_000, perDayMicro: 300_000 },
    delivery: { space: 'work', notify: 'inbox' },
    trigger: { kind: 'cron', expr: '0 10 * * *', tz: 'owner' },
    ...more,
  },
});

export interface DesignerLab extends SkillsTest {
  /** The bot writes the draft into its folder and shows it on a card. */
  show(w: AtWork, given: unknown, slug?: string): Promise<Called>;
  /** Asks for the bot of a card that `show` made, and answers nothing yet. */
  ask(w: AtWork, shown: Called, more?: JsonObject): Promise<Called>;
  bots(): string[];
}

/** The real bots, tools, skills and policy with a phone that signs. */
export async function designerLab(t: TestContext): Promise<DesignerLab> {
  const x = (await skillsStart(t, { shipped: 'real' })) as DesignerLab;
  let n = 0;
  x.show = async (w, given, slug = 'trips') => {
    // The owner has written back, so the run was taken up again, whatever it had waited for.
    w.ctx = { ...w.ctx };
    const path = `${slug}.xinu-recipe.json`;
    // Another folder for each, since a file that is there is written over only by its digest.
    const at = `drafts-${++n}/${path}`;
    const wrote = await x.call(w, 'files_write', {
      op: 'write',
      ...{ path: at, content: typeof given === 'string' ? given : JSON.stringify(given) },
    });
    if (wrote.isError === true) return wrote;
    return x.call(w, 'send_card', { op: 'file', path: at });
  };
  x.ask = (w, shown, more = {}) =>
    x.call(w, 'tool_call', {
      ...{ op: 'call', name: 'bot_admin', operation: 'create' },
      args: { slug: 'trips', recipeBlob: said(shown)['blob'] ?? '', reason: 'You asked for it', ...more },
    });
  x.bots = () =>
    x.read((r) =>
      x
        .port('roster')
        .all(r)
        .map((b) => b.slug)
        .sort(),
    );
  return x;
}
