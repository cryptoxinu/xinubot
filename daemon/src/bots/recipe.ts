import type { BotRecipe, Json, JsonObject, RecipeFile, RecipeProfile } from '@xinu/proto';
import * as valid from '@xinu/proto/validators';
import { XinuError } from '../errors.ts';
import { takenTask } from '../tasks/share/in.ts';
import { textOf } from '../tasks/teach/files.ts';
import { isToolName, writeBot } from './bot-file.ts';
import { bodyOf, withFront } from './front-matter.ts';
import { TakenNames } from './home-paths.ts';
import type { HomeFile, HomeView } from './home-repo.ts';
import type { NewBot } from './new-bot.ts';

export const RECIPE_FORM = '.xinu-recipe.json';
export const MAX_RECIPE_BYTES = 2_000_000;
/** What an import left out, and why. Neither repeats what the file says. */
export interface Skipped {
  what: string;
  why: string;
}

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const wrong = (field: string, why: string): never => {
  throw new XinuError('invalid_argument', `${field} ${why}`, { field });
};

/** The fields of an object that a recipe knows. */
function known(v: unknown, keys: readonly string[], at: string, skipped: Skipped[]): unknown {
  if (!isObject(v)) return v;
  const others = Object.keys(v).filter((k) => !keys.includes(k));
  if (others.length > 0) skipped.push({ what: at, why: `${others.length} fields that no recipe has` });
  return Object.fromEntries(Object.entries(v).filter(([k]) => keys.includes(k)));
}

const KEYS = {
  top: [
    ...['schemaVersion', 'exportedAt', 'profile', 'memory', 'skills', 'automations', 'plugins'],
    ...['gettingStarted', 'tools'],
  ],
  profile: ['name', 'role', 'look', 'soul', 'voices'],
  memory: ['core', 'notes'],
  note: ['name', 'text'],
  skill: ['name', 'files'],
  automation: ['slug', 'automation', 'files'],
  plugin: ['name', 'source', 'commit'],
} as const;

/**
 * A recipe that came from anywhere. A wrong profile refuses it; any other wrong entry is left out and listed. Fields
 * that it does not know go, so a permission in it is nothing.
 */
export function readRecipe(given: unknown): { recipe: BotRecipe; skipped: Skipped[] } {
  const skipped: Skipped[] = [];
  const top = known(given, KEYS.top, 'the recipe', skipped);
  if (!isObject(top)) return wrong('recipe', 'is no recipe');
  if (Buffer.byteLength(JSON.stringify(top)) > MAX_RECIPE_BYTES) return wrong('recipe', 'has more than 2 MB');
  if (top['schemaVersion'] !== 1) return wrong('schemaVersion', 'is one that this version does not read');
  const profile = known(top['profile'], KEYS.profile, 'profile', skipped);
  if (!valid.validateRecipeProfile(profile)) return wrong('profile', 'is not whole');

  const list = <T>(v: unknown, at: string, keys: readonly string[], is: (v: unknown) => v is T): T[] =>
    (Array.isArray(v) ? v : []).flatMap((entry, i) => {
      const what = `${at} ${i + 1}`;
      const x = known(entry, keys, what, skipped);
      if (is(x)) return [x];
      skipped.push({ what, why: 'is not whole' });
      return [];
    });
  const memory = known(top['memory'], KEYS.memory, 'memory', skipped);
  const said = isObject(memory) ? memory : {};
  const { gettingStarted } = top;
  const tools = Array.isArray(top['tools']) ? top['tools'] : [];
  if (!tools.every(isToolName)) skipped.push({ what: 'tools', why: 'some are no names of tools' });
  return {
    recipe: {
      ...{ schemaVersion: 1, profile },
      memory: {
        core: typeof said['core'] === 'string' ? said['core'] : '',
        notes: list(said['notes'], 'note', KEYS.note, valid.validateRecipeNote),
      },
      skills: list(top['skills'], 'skill', KEYS.skill, valid.validateRecipeSkill),
      automations: list(top['automations'], 'automation', KEYS.automation, valid.validateRecipeAutomation),
      plugins: list(top['plugins'], 'plug-in', KEYS.plugin, valid.validateRecipePlugin),
      gettingStarted: typeof gettingStarted === 'string' ? gettingStarted.slice(0, 4000) : '',
      tools: [...new Set(tools.filter(isToolName))].slice(0, 100),
    },
    skipped,
  };
}

/** Of a job, what only its own installation can say: who it reads as, whether it runs, and who allowed that. */
const OWN_KEY = /^(?:accounts?|approv\w*|binding|digest|enabled|holds?|provenance)$/i;
/** The same value with its keys in order, without those, and in this space. */
export function plainJob(v: Json, space: string): Json {
  if (Array.isArray(v)) return v.map((x) => plainJob(x, space));
  if (!isObject(v)) return v;
  const entries = Object.entries(v)
    .filter(([k]) => !OWN_KEY.test(k))
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return Object.fromEntries(entries.map(([k, x]) => [k, k === 'space' ? space : plainJob(x, space)]));
}
export const jobText = (v: Json): string => `${JSON.stringify(v, null, 2)}\n`;

/** An automation without what says that it may run. */
export function jobOff(text: string, provenance: 'bot' | 'imported'): string {
  let job: unknown;
  try {
    job = JSON.parse(text);
  } catch {
    job = null;
  }
  if (!isObject(job)) return wrong('automation.json', 'is no object of JSON');
  const own = Object.entries(job).filter(([k]) => !OWN_KEY.test(k));
  return jobText(plainWith(Object.fromEntries(own), { provenance }));
}

/** Switches a skill off, and takes from it what would allow it something (rule 28). */
export const skillOff = (text: string): string =>
  withFront(withFront(text, ['allowed-tools'], undefined), ['metadata', 'xinu-enabled'], 'false');

/** The folder of the bot that a recipe makes: in `ask`, with the tools it names, and nothing of it switched on. */
export function folderOf(
  recipe: BotRecipe,
  o: {
    slug: string;
    /** In the place of the one that the recipe says. */
    name?: string;
    /** The first takes the memory. */
    spaces: string[];
    /** Chosen here by the owner. A portable recipe cannot supply a local file. */
    picture?: string;
    /** A bot of this Mac wrote it for the owner, who has not seen it yet. Any other recipe came from elsewhere. */
    isDraft?: true;
    /** Throws for a text that cannot stand at this path. */
    check: (path: string, text: string) => void;
  },
): { bot: NewBot; skipped: Skipped[] } {
  const { slug, spaces, check, isDraft = false } = o;
  const [space = ''] = spaces;
  const root = `bots/${slug}`;
  const skipped: Skipped[] = [];
  const files = new Map<string, string>();
  const names = new TakenNames();
  const { profile, memory } = recipe;
  const voices = (profile.voices ?? []).filter((v) => spaces.includes(v.space));
  if (voices.length < (profile.voices ?? []).length)
    skipped.push({ what: 'voices', why: 'some are for a space that the bot does not work in' });

  const must = (path: string, text: string): void => {
    check(path, text);
    names.add(path);
    files.set(path, text);
  };
  must(
    `${root}/BOT.yaml`,
    botText({ ...profile, name: o.name ?? profile.name }, voices, spaces, recipe.tools ?? [], o.picture),
  );
  must(`${root}/SOUL.md`, profile.soul);
  for (const s of spaces) must(`${root}/memory/${s}/MEMORY.md`, s === space ? memory.core : '');

  /** All files of an entry, or none. */
  const entry = (what: string, make: () => HomeFile[]): void => {
    try {
      const made = make().map(({ path, text }) => ({ path, text: text ?? '' }));
      if (new Set([...files.keys(), ...made.map((f) => f.path)]).size < files.size + made.length)
        throw new XinuError('conflict', 'the name is there twice');
      const own = new TakenNames();
      for (const f of made) {
        check(f.path, f.text);
        names.requireFree(f.path);
        own.add(f.path);
      }
      for (const f of made) {
        names.take(f.path);
        files.set(f.path, f.text);
      }
    } catch (e) {
      skipped.push({ what, why: e instanceof XinuError ? e.message : 'it cannot be read' });
    }
  };
  const below = (folder: string, all: readonly RecipeFile[]): HomeFile[] =>
    all.map((f) => ({ path: `${folder}/${f.path}`, text: f.text }));
  memory.notes.forEach(({ name, text }, i) =>
    entry(`note ${i + 1}`, () => [
      { path: `${root}/notes/${name}.md`, text: withFront(text, ['space'], space) },
    ]),
  );
  // What it begins its first talk with stands in the folder, so that the owner reads and signs it with the rest.
  if (isDraft && recipe.gettingStarted.trim() !== '')
    entry('gettingStarted', () => [
      {
        path: `${root}/notes/${OPENING_NOTE}.md`,
        text: withFront(`${recipe.gettingStarted.trim()}\n`, ['space'], space),
      },
    ]);
  recipe.skills.forEach(({ name, files: all }, i) =>
    entry(`skill ${i + 1}`, () => {
      if (!all.some((f) => f.path === 'SKILL.md'))
        throw new XinuError('invalid_argument', 'it has no SKILL.md');
      const json = all.find((f) => f.path === 'task.json')?.text;
      if (json !== undefined) {
        const at = recipe.exportedAt;
        // The sheet of a task says since when it holds, and nothing else in the file does.
        if (at === undefined)
          throw new XinuError(
            'invalid_argument',
            'it is a task, and the file does not say when it was saved',
          );
        const taken = takenTask(jsonOf(json), { name, at });
        if (taken.left.length > 0)
          skipped.push({ what: `skill ${i + 1}`, why: `a task brings no ${taken.left.join(', no ')}` });
        return below(`${root}/skills/${name}`, [
          { path: 'SKILL.md', text: skillOff(textOf(taken.task, space)) },
          { path: 'task.json', text: `${JSON.stringify(taken.task, null, 2)}\n` },
        ]);
      }
      return below(`${root}/skills/${name}`, all).map((f) =>
        f.path.endsWith(`/${name}/SKILL.md`) ? { ...f, text: skillOff(f.text ?? '') } : f,
      );
    }),
  );
  recipe.automations.forEach(({ slug: job, automation, files: more = [] }, i) =>
    entry(`automation ${i + 1}`, () => {
      if (automation['task'] !== undefined)
        throw new XinuError('invalid_argument', 'a task from elsewhere brings no time of its own');
      const folder = `${root}/automations/${job}`;
      // A draft names the accounts and the space of this Mac. Those of a file from elsewhere are somebody else's.
      const plain = isDraft ? automation : (plainJob(automation, space) as JsonObject);
      const text = jobText(plainWith(plain, { slug: job, provenance: isDraft ? 'bot' : 'imported' }));
      return [{ path: `${folder}/automation.json`, text }, ...below(folder, more)];
    }),
  );
  for (let i = 0; i < recipe.plugins.length; i++)
    skipped.push({ what: `plug-in ${i + 1}`, why: 'an import fetches nothing' });
  return { bot: { slug, files: [...files].map(([path, text]) => ({ path, text })) }, skipped };
}
const jsonOf = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    throw new XinuError('invalid_argument', 'its task.json is no JSON');
  }
};
/** The note with which a new bot begins its first talk. */
const OPENING_NOTE = 'getting-started';
/** What stands in it, without its first lines, or null for a bot that has none. */
export function openingOf(view: Pick<HomeView, 'read'> | null, slug: string): string | null {
  const note = view?.read(`bots/${slug}/notes/${OPENING_NOTE}.md`) ?? null;
  return note === null ? null : bodyOf(note);
}

const plainWith = (v: JsonObject, more: JsonObject): JsonObject =>
  Object.fromEntries(Object.entries({ ...v, ...more }).sort(([a], [b]) => (a < b ? -1 : 1)));

const botText = (
  { name, role, look }: RecipeProfile,
  voices: NonNullable<RecipeProfile['voices']>,
  spaces: string[],
  allow: string[],
  picture?: string,
): string =>
  writeBot(
    {
      name,
      voices,
      ...(role === undefined ? {} : { role }),
      ...(look === undefined ? {} : { look: picture === undefined ? look : { ...look, picture } }),
    },
    { spaces, primary: false, mode: 'ask', allow, pinned: [], peers: [] },
  );
