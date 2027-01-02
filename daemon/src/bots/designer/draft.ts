import type { BotRecipe, JsonObject } from '@xinu/proto';
import * as valid from '@xinu/proto/validators';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { mcpServer } from '../../policy/settings.ts';
import { readAutomation } from '../../scheduler/automation.ts';
import type { FilePreview } from '../../tools/files/previews.ts';
import type { Tool } from '../../tools/types.ts';
import { readVoices, shippedVoices } from '../../voices/load.ts';
import type { Home } from '../home-repo.ts';
import { parsed } from '../import/recipe.ts';
import { isBotSlug, isSpace } from '../names.ts';
import { type Makers, type NewBot, requireNew, textOfNew } from '../new-bot.ts';
import type { Clock } from '../../ports.ts';
import { talkOf } from './talk.ts';
import { MAX_RECIPE_BYTES, RECIPE_FORM, folderOf, readRecipe } from '../recipe.ts';

/** An approval shows no more than this, so a larger bot can only come as an import. */
export const MAX_SHOWN_BYTES = 64 * 1024;
const MOST_AUTOMATIONS = 2;
const MOST_NAMED = 20;

/** What only the owner gives a bot. A draft that asks for it is wrong, though it would get nothing by it (rule 28). */
const RIGHTS = /^(?:allow|grants?|mode|peers(?:_readable)?|permissions?|pin(?:ned|s)?|primary|rights)$/i;
/** What says that an automation may run already. */
const RUNS = /^(?:approv\w*|binding|digest|enabled|holds?)$/i;
const KEYS = [
  ...['schemaVersion', 'profile', 'memory', 'skills', 'automations', 'plugins', 'gettingStarted', 'tools'],
];

export interface DraftParts {
  repo: Home;
  makers: Makers;
  tools: () => readonly Tool[];
  /** Whether this connection works in that space. */
  connects: (r: Reader, server: string, space: string) => boolean;
}

/** The file of a draft, and the interview that it says it comes from. That is a word to us and no part of the bot. */
export function draftOf(text: string): { given: unknown; interview?: unknown } {
  const all = parsed(text);
  if (!isObject(all) || !Object.hasOwn(all, 'interview')) return { given: all };
  const { interview, ...given } = all;
  return { given, interview };
}
/** Of a call and of the draft that it is for: both name one interview, or one of the two does. */
export function interviewOf(named: string | undefined, draft: unknown): string | undefined {
  if (draft !== undefined && (typeof draft !== 'string' || draft.length > 64))
    throw new XinuError('invalid_argument', 'interview is the id that design gave', { field: 'interview' });
  if (named !== undefined && draft !== undefined && named !== draft)
    throw new XinuError('invalid_argument', `the draft is of another interview, ${plain(draft)}`, {
      field: 'interview',
    });
  return named ?? draft;
}

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const plain = (name: string): string => name.replaceAll(/[^\w.:-]+/g, ' ').slice(0, 60);

/** What a draft says that no draft may: a right, an automation that runs, and a field that nothing reads. */
function forbidden(given: JsonObject): string[] {
  const faults: string[] = [];
  const at = (where: string, v: unknown): void => {
    if (isObject(v))
      for (const key of Object.keys(v))
        if (RIGHTS.test(key))
          faults.push(`${where}${plain(key)} is not for a draft: the owner alone sets what a bot may do`);
  };
  at('', given);
  at('profile.', given['profile']);
  for (const key of Object.keys(given))
    if (!KEYS.includes(key) && !RIGHTS.test(key)) faults.push(`${plain(key)} is no field of a draft`);
  for (const name of ['skills', 'plugins'])
    if (Array.isArray(given[name]) && given[name].length > 0)
      faults.push(`${name} stays empty in a draft: they come later, each with a yes of its own`);
  const jobs = Array.isArray(given['automations']) ? given['automations'] : [];
  if (jobs.length > MOST_AUTOMATIONS)
    faults.push(`automations are ${jobs.length}, and a draft has at most ${MOST_AUTOMATIONS}`);
  jobs.forEach((job, i) => {
    const inside = isObject(job) && isObject(job['automation']) ? job['automation'] : {};
    for (const key of [...Object.keys(isObject(job) ? job : {}), ...Object.keys(inside)])
      if (RUNS.test(key))
        faults.push(
          `automation ${i + 1}: ${plain(key)} is not for a draft: it is off until the owner turns it on`,
        );
  });
  return faults;
}

/** The tools that nobody here has, by the names that a draft gives. */
function unknownTools(r: Reader, o: DraftParts, tools: readonly unknown[], spaces: readonly string[]) {
  const known = new Map(o.tools().map((t) => [t.name, t]));
  return tools.flatMap((given) => {
    const name = String(given);
    const server = mcpServer(name);
    if (server !== null)
      return spaces.some((s) => o.connects(r, server.slice('mcp:'.length), s))
        ? []
        : [`tools: ${plain(name)} is no connection of ${spaces.join(' or ')}`];
    const [tool = '', ...rest] = name.split('.');
    const operation = rest.join('.');
    const there = known.get(tool);
    return there !== undefined && (rest.length === 0 || Object.hasOwn(there.operations, operation))
      ? []
      : [`tools: there is no ${plain(name)}`];
  });
}

/** An audience that is not known yet is none of these: it becomes a proposal of its own once the bot is there (rule 31). */
function wrongVoices(r: Reader, o: DraftParts, recipe: BotRecipe): string[] {
  const { set } = readVoices(o.repo.view(r), shippedVoices());
  return (recipe.profile.voices ?? []).flatMap(({ space, voice, audience }) => [
    ...(isSpace(space) ? [] : [`voices: there is no space ${plain(space)}`]),
    ...(set.voices.has(voice) ? [] : [`voices: there is no voice ${plain(voice)}`]),
    ...(/^[a-z0-9][a-z0-9_-]{0,63}$/.test(audience)
      ? []
      : [`voices: ${plain(audience)} is no short name of an audience`]),
  ]);
}

export interface Draft {
  recipe: BotRecipe;
  bot: NewBot;
}

/**
 * A draft that a bot wrote, held against all that is known of a bot here (rule 26). It throws with every fault by its name,
 * so that one more file is enough, and it says nothing of what a wrong text holds.
 */
export function checkedDraft(
  r: Reader,
  o: DraftParts,
  d: { text: string; slug: string; spaces: readonly string[]; name?: string },
): Draft {
  const { slug, spaces } = d;
  if (Buffer.byteLength(d.text) > MAX_RECIPE_BYTES) throw faulty(['it is larger than 2 MB']);
  const { given } = draftOf(d.text);
  if (!isObject(given)) throw faulty(['it is no object']);
  const faults = forbidden(given);
  if (!isBotSlug(slug)) faults.push(`the file is called <short name>${RECIPE_FORM}, with small letters`);
  if (!valid.validateBotRecipe(given))
    for (const { path, rule } of valid.validateBotRecipe.faults)
      // A field too much is named above already.
      if (rule !== 'additionalProperties')
        faults.push(`${plain(path.slice(1).replaceAll('/', '.')) || 'the draft'} breaks the rule ${rule}`);
  const draft = ((): Draft | null => {
    try {
      const { recipe, skipped } = readRecipe(given);
      const made = folderOf(recipe, {
        ...{ slug, spaces: [...spaces], isDraft: true },
        ...(d.name === undefined ? {} : { name: d.name }),
        // Each text by itself, so that the second fault is told with the first.
        check(path, text) {
          try {
            o.repo.check(path, text);
          } catch (e) {
            faults.push(`${path.replace(`bots/${slug}/`, '')}: ${wordsOf(e)}`);
          }
        },
      });
      for (const { what, why } of [...skipped, ...made.skipped])
        if (!why.includes('no recipe has')) faults.push(`${what}: ${why}`);
      faults.push(...wrongVoices(r, o, recipe));
      return { recipe, bot: made.bot };
    } catch (e) {
      faults.push(wordsOf(e));
      return null;
    }
  })();
  faults.push(...unknownTools(r, o, Array.isArray(given['tools']) ? given['tools'] : [], spaces));
  for (const { path, text } of draft?.bot.files ?? []) {
    if (!path.endsWith('/automation.json')) continue;
    const name = path.split('/').at(-2) ?? '';
    try {
      const { delivery } = readAutomation(JSON.parse(text ?? ''));
      if (!spaces.includes(delivery.space))
        faults.push(`automation ${name}: this bot does not work in the space ${plain(delivery.space)}`);
    } catch (e) {
      faults.push(`automation ${name}: ${wordsOf(e)}`);
    }
  }
  if (draft !== null && faults.length === 0) {
    try {
      requireNew(r, o.makers, draft.bot);
    } catch (e) {
      faults.push(wordsOf(e));
    }
    if (Buffer.byteLength(textOfNew(draft.bot)) > MAX_SHOWN_BYTES)
      faults.push('it is too long to be read on one card: 64 KB is the most');
  }
  if (draft === null || faults.length > 0) throw faulty(faults);
  return draft;
}
const wordsOf = (e: unknown): string => {
  if (e instanceof XinuError) return e.message;
  throw e;
};
function faulty(all: readonly string[]): XinuError {
  const faults = [...new Set(all)];
  const shown = faults.slice(0, MOST_NAMED).map((f, i) => `${i + 1}. ${f}`);
  const more = faults.length - shown.length;
  return new XinuError(
    'invalid_argument',
    `this draft is not right yet. ${shown.join('; ')}${more > 0 ? `; and ${more} more` : ''}`,
    { field: 'path', reason: 'draft_faults', faults: faults.slice(0, MOST_NAMED) },
  );
}

/** The bot with what the owner said of it, on the card and in what is signed. */
export const withTalk = (bot: NewBot, talk: string[]): NewBot => (talk.length === 0 ? bot : { ...bot, talk });

/** The spaces of a draft before anybody named them: that of the chat, and those that it has a voice for. */
export function spacesOfDraft(given: unknown, space: string): string[] {
  const profile = isObject(given) ? given['profile'] : undefined;
  const voices = isObject(profile) && Array.isArray(profile['voices']) ? profile['voices'] : [];
  const named = voices.flatMap((v) => (isObject(v) && isSpace(v['space']) ? [String(v['space'])] : []));
  return [...new Set([space, ...named])];
}

/** Shows the folder of a draft as it will stand on the card that is signed, or says what is wrong and shows no card. */
export const draftPreview =
  (o: DraftParts & { read: <T>(fn: (r: Reader) => T) => T; clock: Clock }): FilePreview =>
  ({ name, data, threadId, space }) =>
    Promise.try(() => {
      const text = new TextDecoder().decode(data);
      const { given, interview: named } = draftOf(text);
      // A bot that was saved as a file is no draft: its skills are in it, and it comes back as an import.
      if (isObject(given) && given['exportedAt'] !== undefined) return null;
      const slug = name.slice(0, -RECIPE_FORM.length);
      const spaces = spacesOfDraft(given, space);
      return o.read((r) => {
        const { bot } = checkedDraft(r, o, { text, slug, spaces });
        const interview = interviewOf(undefined, named);
        const about = { threadId, now: o.clock.now(), isDraft: true };
        return textOfNew(
          withTalk(bot, talkOf(r, { ...about, ...(interview === undefined ? {} : { interview }) })),
        );
      });
    });
