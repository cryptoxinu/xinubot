import type { BotRecipe, NewBotAnswer, NewBotRequest, StarterBot } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { BlobStore, Tx } from '../store/index.ts';
import { MAX_NAME, type Only, type Routing, isLine } from './bot-file.ts';
import { spacesOfFiles } from './file-spaces.ts';
import type { Home } from './home-repo.ts';
import { isFreeSlug } from './like-names.ts';
import { colourIn, lookOf, shapeIn } from './look.ts';
import { isBotSlug, isSpace } from './names.ts';
import { withRouting } from './model-part.ts';
import { type Makers, type NewBot, requireNew, shortOfNew, textOfNew } from './new-bot.ts';
import { holdPicture } from './picture-refs.ts';
import type { ProposalQueue } from './proposals.ts';
import { folderOf, readRecipe } from './recipe.ts';
import { starter, starters } from './starters.ts';

/**
 * What a bot from the owner's own words may ask to do: what the bots that ship may, without the tool that makes bots and
 * the one of a single service, and systems, as "be my stock picker" is such a job. In the mode `ask` each use is a
 * question, and the owner reads the list before they sign.
 */
const EVERYDAY = [
  'browser',
  'calendar',
  'draft_message',
  'files_write',
  'mail',
  'reminders',
  'schedule',
  'system',
];
const MAX_ROLE = 100;
const MAX_STEM = 56;

const wrong = (field: string, why: string): never => {
  throw new XinuError('invalid_argument', `${field} ${why}`, { field });
};

/** The bots that ship, as far as somebody who picks one needs to know them. */
export const starterBots = (): StarterBot[] =>
  starters().map((slug) => {
    const { name, role = '', look, voices = [] } = starter(slug).profile;
    return {
      ...{ slug, name, role, look: lookOf(slug, look) },
      spaces: [...new Set(voices.map((v) => v.space))],
    };
  });

export interface OwnBotParts extends Makers {
  blobs: () => BlobStore;
  repo: () => Home;
  queue: ProposalQueue;
  /** Refuses an agent that no bot of these spaces could use (R-736). Null: nothing here keeps a bot to one. */
  agents: () => {
    check(r: Reader, only: Only, spaces: readonly string[]): void;
    known(): Promise<void>;
  } | null;
}

/**
 * Asks for a bot that the owner wants, by its name and its job. The daemon writes the folder, so what the owner signs is
 * all that the bot begins with. One wish of a device waits at a time: a new one takes the place of the last.
 */
export function askForBot(t: Tx, o: OwnBotParts, wish: NewBotRequest, deviceId: string): NewBotAnswer {
  const name = wish.name.trim();
  const { spaces } = wish;
  if (!isLine(name, MAX_NAME)) wrong('name', 'is no name');
  if (!spaces.every(isSpace) || new Set(spaces).size < spaces.length) wrong('spaces', 'are work, personal');
  const slug = freeSlug(t, o, name);
  const { picture } = wish.look;
  const { bot: made } = folderOf(recipeOf(wish, name), {
    ...{ slug, name, spaces },
    ...(picture === undefined ? {} : { picture }),
    check: (path, text) => o.repo().check(path, text),
  });
  const bot = withAgent(made, agentOf(t, o, wish));
  requireNew(t, o, bot);
  for (const { id, source } of o.queue.open(t, 'bot'))
    if ((source as { deviceId?: unknown }).deviceId === deviceId) o.queue.lapse(t, id);
  const text = textOfNew(bot);
  const id = o.queue.queue(t, {
    ...{ kind: 'bot', target: `bots/${slug}`, diff: text, short: shortOfNew(bot) },
    ...{ origin: 'owner', tainted: false, source: { deviceId } },
    change: {
      text,
      ...(wish.starter === undefined ? {} : { starter: startsFrom(wish.starter, o.version()) }),
    },
    // The owner may want today what they turned down yesterday.
    same: { text, wish: wish.clientOpId, ...(picture === undefined ? {} : { deviceId }) },
    spaces: spacesOfFiles(t, { home: o.repo(), roster: o.roster }, bot.files, spaces),
    oneLine: `A new bot: ${name}`,
  });
  if (picture !== undefined) holdPicture(t, o.blobs(), id, deviceId, picture, o.clock.now());
  const found = o.queue.find(t, id);
  if (found === null) throw new Error('a proposal that was just made is not there');
  const { change, ...proposal } = found;
  void change;
  return { slug, proposal };
}

/** The agent that it is kept to. It stands in the file of the bot, so the owner signs it with all else. */
function agentOf(t: Tx, o: OwnBotParts, { only, elsewhere, efficient, spaces }: NewBotRequest): Routing {
  if (only !== undefined) {
    const agents = o.agents();
    if (agents === null) throw new XinuError('unsupported', 'the models are switched off', { field: 'only' });
    agents.check(t, only, spaces);
  }
  return {
    ...(only === undefined ? {} : { only }),
    ...(only !== undefined && elsewhere === true ? { elsewhere } : {}),
    ...(efficient === true ? { efficient } : {}),
  };
}
const withAgent = (bot: NewBot, routing: Routing): NewBot => ({
  ...bot,
  files: bot.files.map((f) =>
    f.path === `bots/${bot.slug}/BOT.yaml` && f.text !== null
      ? { ...f, text: withRouting(f.text, routing) }
      : f,
  ),
});

/** So that a later version of the starter can be joined with what the owner wrote below it (R-567). */
const startsFrom = (slug: string, version: string) => ({ slug, version, soul: starter(slug).profile.soul });

/** A starter keeps its character, and what the owner wrote stands below it. */
function recipeOf(wish: NewBotRequest, name: string): BotRecipe {
  const job = (wish.job ?? '').trim();
  const { shape, colour } = wish.look;
  const look = {
    shape: shapeIn(shape) ?? wrong('look', 'has no such shape'),
    colour: colourIn(colour) ?? wrong('look', 'has no such colour'),
  };
  if (wish.starter !== undefined) {
    const recipe = starter(wish.starter);
    const { profile } = recipe;
    const soul =
      job === '' ? profile.soul : `${profile.soul.trimEnd()}\n\n## What the owner asked for\n\n${job}\n`;
    return { ...recipe, profile: { ...profile, name, look, soul } };
  }
  if (job === '') wrong('job', 'is missing');
  const role = roleOf(job);
  return readRecipe({
    schemaVersion: 1,
    profile: { name, look, soul: `${job}\n`, ...(role === '' ? {} : { role }) },
    memory: { core: '', notes: [] },
    ...{ skills: [], automations: [], plugins: [], gettingStarted: '', tools: EVERYDAY },
  }).recipe;
}

/** The job as the one line that stands beside the name of a bot. */
function roleOf(job: string): string {
  const line = job.replaceAll(/[\p{C}\s]+/gu, ' ').trim();
  const signs = [...line];
  return signs.length <= MAX_ROLE
    ? line
    : `${signs
        .slice(0, MAX_ROLE - 1)
        .join('')
        .trimEnd()}…`;
}

/** The short name that a folder and an address need. The owner never sees it, so a taken one gets a number. */
export function freeSlug(r: Reader, o: Pick<OwnBotParts, 'repo' | 'roster'>, name: string): string {
  const stem =
    name
      .normalize('NFKD')
      .replaceAll(/\p{M}/gu, '')
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, '-')
      .slice(0, MAX_STEM)
      .replaceAll(/^-+|-+$/g, '') || 'bot';
  for (let n = 1; ; n++) {
    const slug = n === 1 ? stem : `${stem}-${n}`;
    // Also not that of a bot that was removed: what it knew is still kept under it.
    const isNew = o.repo().lastChange(r, `bots/${slug}/BOT.yaml`) === null;
    if (isBotSlug(slug) && isNew && isFreeSlug(r, o.roster, slug)) return slug;
  }
}
