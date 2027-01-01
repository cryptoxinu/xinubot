import type { BotRecipe, Json, JsonObject, RecipeFile } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Redactor } from '../ports.ts';
import { readTask } from '../tasks/schema/check.ts';
import { taskToShare } from '../tasks/share/out.ts';
import type { PlainTask } from '../tasks/share/plain-task.ts';
import { textOf } from '../tasks/teach/files.ts';
import { REMOVED } from '../vault/chip.ts';
import { STAND_INS } from '../vault/file-text.ts';
import { frontOf, withFront } from './front-matter.ts';
import { originsOf } from './home-log.ts';
import { type HomeKind, kindOf } from './home-paths.ts';
import type { HomeView } from './home-repo.ts';
import { lookOf } from './look.ts';
import { jobText, plainJob } from './recipe.ts';
import type { Bot } from './roster.ts';
import { mainFileOf, shownIn, spacesOfSkillText } from './skill-front.ts';

export interface Removed {
  kind: string;
  count: number;
}

/** Kinds of files that never leave with a bot (rule 27). */
const NEVER: Partial<Record<HomeKind, string>> = {
  ...{ journal: 'journal', corrections: 'correction' },
  // What it may read was given to a chat here.
  system: 'system',
};

/**
 * A bot as a file for another installation: its texts of one space, and of what it may do the names of its tools alone.
 * What may come from outside, is sensitive or is a secret stays here and is counted.
 */
export function recipeOf(
  r: Reader,
  o: {
    bot: Bot;
    space: string;
    view: HomeView;
    includeNotes: boolean;
    now: number;
    redactor: Redactor;
    /** Whether the talk that asks may know of this file. One that it may not is left out, and nothing says so. */
    mayHear: (path: string) => boolean;
  },
): { recipe: BotRecipe; removed: Removed[] } {
  const { bot, space, view } = o;
  const { file, rights, slug } = bot;
  if (file === null) throw new XinuError('conflict', 'the file of this bot cannot be read', { bot: slug });
  const root = `bots/${slug}`;
  const removed = new Map<string, number>();
  const leave = (kind: string, count = 1): void => void removed.set(kind, (removed.get(kind) ?? 0) + count);

  /** The skills that another space has, each counted once, with every file of it. */
  const elsewhere = new Set<string>();
  const texts = new Map<string, string>();
  for (const path of view.list(root).filter(o.mayHear)) {
    const kind = kindOf(path);
    // What the vault holds of the owner is not even named to others.
    const text = view.read(path)?.replace(STAND_INS, REMOVED) ?? null;
    if (kind === null || text === null || kind === 'bot') continue;
    if (kind === 'skill') {
      const main = mainFileOf(path);
      if (shownIn(spacesOfSkillText(view.read(main)), rights.spaces)?.includes(space) === false) {
        elsewhere.add(main);
        continue;
      }
    }
    const never = NEVER[kind];
    if (never !== undefined) leave(never);
    else if (originsOf(r, path).includes('untrusted')) leave('untrusted');
    else texts.set(path.slice(root.length + 1), text);
  }
  if (elsewhere.size > 0) leave('other_space', elsewhere.size);
  /** Each entry of a folder of folders, with its files. */
  const folders = (of: string): [string, RecipeFile[]][] => {
    const found = new Map<string, RecipeFile[]>();
    for (const [path, text] of texts) {
      const [top, name = '', ...rest] = path.split('/');
      if (top === of) found.set(name, [...(found.get(name) ?? []), { path: rest.join('/'), text }]);
    }
    return [...found];
  };

  const notes = [...texts].flatMap(([path, text]) => {
    const name = /^notes\/(.+)\.md$/.exec(path)?.[1];
    if (name === undefined) return [];
    const why = whyNoteStays(text, space) ?? (o.includeNotes ? null : 'note');
    if (why === null) return [{ name, text: withFront(text, ['space'], undefined) }];
    leave(why);
    return [];
  });
  const skills = folders('skills').flatMap(([name, files]) => {
    const json = files.find((f) => f.path === 'task.json')?.text;
    if (json === undefined)
      return [
        {
          name,
          files: files.map((f) => (f.path === 'SKILL.md' ? { ...f, text: skillPlain(f.text) } : f)),
        },
      ];
    // What the owner taught goes as a task that travels, or not at all (SEC-380).
    const made = taskFrom(r, json, { space, redactor: o.redactor, at: o.now });
    if (typeof made === 'string') {
      leave(made);
      return [];
    }
    if (made.left.length > 0) leave('task_part', made.left.length);
    return [
      {
        name,
        files: [
          { path: 'SKILL.md', text: skillPlain(textOf(made.task, space)) },
          { path: 'task.json', text: jobText(made.task as unknown as Json) },
        ],
      },
    ];
  });
  const automations = folders('automations').flatMap(([job, files]) => {
    const made = jobFrom(files.find((f) => f.path === 'automation.json')?.text, job, space);
    if (made === null) return [];
    if (typeof made === 'string') {
      leave(made);
      return [];
    }
    const others = files.filter((f) => f.path !== 'automation.json');
    return [{ slug: job, automation: made, ...(others.length === 0 ? {} : { files: others }) }];
  });

  const { name, role, look, voices } = file;
  // As it looks here, whatever its short name will be there. A picture stays.
  const { shape, colour } = lookOf(slug, look);
  const own = voices.filter((v) => v.space === space);
  const allow = rights.allow ?? [];
  const whole: BotRecipe = {
    schemaVersion: 1,
    exportedAt: o.now,
    profile: {
      name,
      ...(role === '' ? {} : { role }),
      look: { shape, colour },
      soul: texts.get('SOUL.md') ?? '',
      ...(own.length === 0 ? {} : { voices: own }),
    },
    memory: { core: texts.get(`memory/${space}/MEMORY.md`) ?? '', notes },
    ...{ skills, automations, plugins: [], gettingStarted: '' },
    ...(allow.length === 0 ? {} : { tools: allow }),
  };
  const { value, hits } = o.redactor.redactJson(whole as unknown as Json, 'provider', { thread: null });
  for (const h of hits) leave('secret', h.count);
  return {
    recipe: value as unknown as BotRecipe,
    removed: [...removed].sort(([a], [b]) => (a < b ? -1 : 1)).map(([kind, count]) => ({ kind, count })),
  };
}
export const recipeText = (r: BotRecipe): string => jobText(r as unknown as Json);

/** Why a note may not leave, or null. One that says nothing of its space may be of either. */
export function whyNoteStays(text: string, space: string): string | null {
  try {
    const front = frontOf(text);
    if (front['space'] !== space) return 'other_space';
    return front['sensitive'] === undefined || front['sensitive'] === false ? null : 'sensitive';
  } catch {
    return 'unreadable';
  }
}
function skillPlain(text: string): string {
  const plain = withFront(text, ['metadata', 'xinu-enabled'], undefined);
  return withFront(plain, ['allowed-tools'], undefined);
}

/** The task as it may travel, or why it stays. */
function taskFrom(r: Reader, json: string, o: Parameters<typeof taskToShare>[2]): PlainTask | string {
  try {
    return taskToShare(r, readTask(json), o);
  } catch (e) {
    if (!(e instanceof XinuError)) throw e;
    const { reason } = e.details ?? {};
    return typeof reason === 'string' ? reason : 'unreadable';
  }
}
/** The job, or why it stays. */
function jobFrom(text: string | undefined, slug: string, space: string): JsonObject | string | null {
  let job: Json;
  try {
    job = JSON.parse(text ?? '') as Json;
  } catch {
    return 'unreadable';
  }
  if (typeof job !== 'object' || job === null || Array.isArray(job)) return 'unreadable';
  // Code has made it for something of this installation, so it is nothing of the bot.
  if (job['provenance'] === 'system') return null;
  // It says when, and with which words of the owner, a task of theirs is done.
  if (job['task'] !== undefined) return 'routine_of_task';
  const spaces = spacesIn(job);
  return spaces.every((s) => s === space) ? (plainJob({ ...job, slug }, space) as JsonObject) : 'other_space';
}
const spacesIn = (v: Json): Json[] =>
  typeof v !== 'object' || v === null
    ? []
    : Object.entries(v).flatMap(([k, x]) => (k === 'space' && !Array.isArray(v) ? [x] : spacesIn(x)));
