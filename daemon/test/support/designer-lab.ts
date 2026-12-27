import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Field, Known } from '../../src/bots/designer/interview.ts';
import type { DesignArgs } from '../../src/tools/bot-admin/design.ts';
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

export const design = (x: DesignerLab, w: AtWork, args: DesignArgs) => {
  // With an answer the run is taken up again.
  w.ctx = { ...w.ctx };
  return x.call(w, 'tool_call', {
    ...{ op: 'call', name: 'bot_admin', operation: 'design' },
    args: args as unknown as JsonObject,
  });
};
/** What is known after this call. */
export const filled = async (x: DesignerLab, w: AtWork, args: DesignArgs) =>
  said(await design(x, w, args)) as unknown as Known & { note: string };
export const listed = async (x: DesignerLab, w: AtWork): Promise<Known[]> =>
  said(await design(x, w, {}))['interviews'] as unknown as Known[];
export const asks = (x: DesignerLab, w: AtWork, interview: string, prompt: string, ...fields: string[]) =>
  design(x, w, { interview, ask: { prompt, fields } } as DesignArgs);
export const plainly = (x: DesignerLab, w: AtWork, prompt: string) => {
  w.ctx = { ...w.ctx };
  return x.call(w, 'ask_owner', { op: 'ask', prompt });
};
/** The last question gets this answer, from the phone of the owner unless `more` says who gave it. */
export const reply = (x: DesignerLab, answer: string, by = x.phone.deviceId, more: JsonObject = {}): void =>
  x.tx((tx) => {
    const card = tx.prepare("SELECT id, body FROM cards WHERE kind = 'question' ORDER BY rowid DESC").get([]);
    const body = {
      ...(JSON.parse(String(card?.['body'])) as { prompt: string; allowFreeText: boolean }),
      ...{ answer, ...more },
    };
    tx.updateCard(String(card?.['id']), { body, state: 'resolved', resolvedBy: by });
  });
export const heard = (words: string) => ({ said: { value: 'as they said', words } });

/** What is known as said, in the words that the model reads. */
export const saidIn = ({ said: all }: Known): Partial<Record<Field, string>> => {
  const out: Partial<Record<Field, string>> = {};
  for (const [field, v] of Object.entries(all) as [Field, string | { words: string }][])
    out[field] = typeof v === 'string' ? v : v.words;
  return out;
};
