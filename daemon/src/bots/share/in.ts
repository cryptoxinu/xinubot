import type { JsonObject, NewBotAnswer, SharedBotAddRequest, SharedBotPreviewAnswer } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Tx } from '../../store/index.ts';
import { MAX_NAME, isLine } from '../bot-file.ts';
import { queueRecipe } from '../bot-proposals.ts';
import type { Home } from '../home-repo.ts';
import { lookOf } from '../look.ts';
import { isSpace } from '../names.ts';
import { type Makers, type NewBot, requireNew } from '../new-bot.ts';
import { freeSlug } from '../own-bot.ts';
import type { ProposalQueue } from '../proposals.ts';
import { type Skipped, folderOf } from '../recipe.ts';
import type { Blueprint, SharedRoutine, SharedSkill } from './blueprint.ts';
import { readShared } from './link.ts';
import { shownOf, startersNote } from './out.ts';

/** What a routine may cost until the owner says another sum: as the routines of the bots that ship. */
const BUDGET = { perRunMicro: 100_000, perDayMicro: 300_000 };

/** As a routine of `home/`. `folderOf` writes that it came from outside, and nothing in it says that it is on. */
const jobOf = (r: SharedRoutine, space: string): JsonObject => ({
  ...{ name: r.name, slug: r.slug, prompt: r.prompt, tools: r.tools, budget: BUDGET },
  trigger: {
    ...{ kind: 'cron', expr: r.cron, tz: 'owner' },
    ...(r.nth === undefined ? {} : { nth: r.nth }),
    ...(r.step === undefined ? {} : { step: { ...r.step } }),
  },
  delivery: { space, notify: 'inbox' },
  ...{ model: 'background', missed: 'run_once', priority: 'normal' },
  why: 'It came with a shared bot, as a prompt for a model.',
});
const filesOf = (s: SharedSkill): { path: string; text: string }[] =>
  'task' in s
    ? [
        { path: 'SKILL.md', text: '' },
        { path: 'task.json', text: JSON.stringify(s.task) },
      ]
    : [
        {
          path: 'SKILL.md',
          text: `---\nname: ${s.name}\ndescription: ${JSON.stringify(s.description)}\n---\n${s.text}`,
        },
      ];

/** The folder that the owner gets to read and to sign. It goes the way of every recipe that comes from elsewhere. */
function made(
  bot: Blueprint,
  o: { slug: string; name: string; spaces: string[]; now: number; check: Home['check'] },
): { bot: NewBot; skipped: Skipped[] } {
  const { slug, name, spaces } = o;
  const [space = ''] = spaces;
  // The same for what it does not say as in the preview, whatever it is called here.
  const { shape, colour } = lookOf(bot.name, bot.look);
  return folderOf(
    {
      ...{ schemaVersion: 1, exportedAt: o.now, plugins: [], gettingStarted: '', tools: bot.tools },
      profile: {
        ...{ name, soul: bot.soul, look: { shape, colour } },
        ...(bot.role === '' ? {} : { role: bot.role }),
      },
      memory: { core: '', notes: startersNote(bot.starters) },
      skills: bot.skills.map((s) => ({ name: s.name, files: filesOf(s) })),
      automations: bot.routines.map((r) => ({ slug: r.slug, automation: jobOf(r, space) })),
    },
    { slug, name, spaces, check: (path, text) => o.check(path, text) },
  );
}

export interface InParts extends Makers {
  repo: () => Home;
  queue: ProposalQueue;
}

const SITE = /https?:\/\/|\bwww\./i;
const counted = (n: number, one: string, many: string): string => (n === 1 ? `1 ${one}` : `${n} ${many}`);

const them = (all: readonly unknown[]): string => (all.length === 1 ? 'it' : 'them');

/** Its skills as they will stand in the folder, and what of it cannot be taken over here. */
export function skillsShown(
  bot: Blueprint,
  o: Pick<InParts, 'repo' | 'clock'>,
): { skills: { name: string; text: string }[]; skipped: Skipped[] } {
  const { bot: folder, skipped } = made(bot, {
    ...{ slug: 'shared-bot', name: bot.name, spaces: ['personal'], now: o.clock.now() },
    check: (path, text) => o.repo().check(path, text),
  });
  const skills = folder.files.flatMap(({ path, text }) => {
    const name = /\/skills\/([^/]+)\/SKILL\.md$/.exec(path)?.[1];
    return name === undefined ? [] : [{ name, text: text ?? '' }];
  });
  return { skills, skipped };
}

/** What a link or a file holds, and what to know before it is added. It changes nothing and fetches nothing. */
export function previewShared(text: string, o: Pick<InParts, 'repo' | 'clock'>): SharedBotPreviewAnswer {
  const { bot, foreign } = readShared(text);
  const { skills, skipped } = skillsShown(bot, o);
  const words = [bot.soul, ...skills.map((s) => s.text), ...bot.routines.map((r) => r.prompt)].join('\n');
  const { routines } = bot;
  return {
    bot: shownOf(bot, skills),
    warnings: [
      'Somebody else wrote this bot. Read what it is told before you add it.',
      ...(routines.length === 0
        ? []
        : [
            `${counted(routines.length, 'routine is', 'routines are')} paused until you switch ${them(routines)} on.`,
          ]),
      ...(skills.length === 0
        ? []
        : [`${counted(skills.length, 'skill is', 'skills are')} off until you switch ${them(skills)} on.`]),
      ...(bot.tools.length === 0 ? [] : ['It asks you each time before it does something outside.']),
      ...(SITE.test(words) ? ['It names addresses on the web.'] : []),
      ...(foreign.length === 0
        ? []
        : [`It asks for ${counted(foreign.length, 'tool', 'tools')} that a shared bot does not get.`]),
      ...(skipped.length === 0
        ? []
        : [
            `${counted(skipped.length, 'part does', 'parts do')} not come along, as it cannot be taken over.`,
          ]),
    ],
  };
}

/**
 * Asks for the bot of a link or a file. What the owner signs is the whole folder, and nothing is there before. One of a device
 * waits at a time.
 */
export function askForShared(
  t: Tx,
  o: InParts,
  { text, name, spaces, clientOpId }: SharedBotAddRequest,
  deviceId: string,
): NewBotAnswer {
  const { bot } = readShared(text);
  const wished = name?.trim();
  const wrong = (field: string, why: string): never => {
    throw new XinuError('invalid_argument', `${field} ${why}`, { field });
  };
  if (wished !== undefined && !isLine(wished, MAX_NAME)) wrong('name', 'is no name');
  if (spaces.length === 0 || !spaces.every(isSpace) || new Set(spaces).size < spaces.length)
    wrong('spaces', 'are work, personal');
  for (const { id, source } of o.queue.open(t, 'recipe')) {
    const from = source as { import?: unknown; deviceId?: unknown } | null;
    if (from?.import === 'shared' && from.deviceId === deviceId) o.queue.lapse(t, id);
  }

  const ask = (called: string): { slug: string } & ReturnType<typeof made> => {
    const slug = freeSlug(t, o, called);
    const all = made(bot, {
      ...{ slug, name: called, spaces, now: o.clock.now() },
      check: (path, x) => o.repo().check(path, x),
    });
    requireNew(t, o, all.bot);
    return { slug, ...all };
  };
  let asked;
  try {
    asked = ask(wished ?? bot.name);
  } catch (e) {
    const { reason, proposed } = e instanceof XinuError ? (e.details ?? {}) : {};
    // Nobody has chosen the name here, so a number behind it is as good.
    if (wished !== undefined || reason !== 'name_in_use' || typeof proposed !== 'string') throw e;
    asked = ask(proposed);
  }
  const id = queueRecipe(
    t,
    { ...o, proposals: () => o.queue },
    {
      ...{ bot: asked.bot, spaces, skipped: asked.skipped },
      from: { deviceId, wish: clientOpId },
    },
  );
  const found = o.queue.find(t, id);
  if (found === null) throw new Error('a proposal that was just made is not there');
  const { change, ...proposal } = found;
  void change;
  return { slug: asked.slug, proposal };
}
