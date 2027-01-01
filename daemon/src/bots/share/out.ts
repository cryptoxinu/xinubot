import type { Json, JsonObject, SharedBot } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Redactor } from '../../ports.ts';
import { cronWords, whenWords } from '../../scheduler/words.ts';
import { MAX_NAME, isLine } from '../bot-file.ts';
import { bodyOf, frontOf } from '../front-matter.ts';
import type { HomeView } from '../home-repo.ts';
import { originsOf } from '../home-log.ts';
import { lookOf } from '../look.ts';
import { recipeOf, whyNoteStays } from '../recipe-export.ts';
import type { Bot } from '../roster.ts';
import {
  ASKS_ALL,
  type Blueprint,
  LIMITS,
  type SharedRoutine,
  type SharedSkill,
  VERSION,
  blueprintJson,
  isModelName,
  mayAsk,
  mayUse,
  readBlueprint,
  sharedTask,
} from './blueprint.ts';
import { type Private, Scrub, factsOf, hasGap, isOnlyGaps } from './scrub.ts';

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const cut = (text: string, most: number): string => [...text].slice(0, most).join('').trim();

export interface ShareParts {
  bot: Bot;
  view: HomeView;
  now: number;
  redactor: Redactor;
  /** Whether the device that asks may know of this file. */
  mayHear: (path: string) => boolean;
}
export interface Out {
  bot: Blueprint;
  /** What stays here, in plain words. */
  leftOut: string[];
}

/**
 * A bot for somebody else. It is made from the same copy as a recipe file, which already leaves out what came from outside,
 * what is of the other space and what this device may not know of; of that it takes the few fields that a blueprint has, and
 * out of each text what is its owner's. What comes out is read once more as if it had come from a stranger.
 */
export function shareOf(r: Reader, o: ShareParts): Out {
  const { bot, view } = o;
  const { rights, file, slug } = bot;
  const [space] = rights.spaces;
  if (file === null || space === undefined)
    throw new XinuError('conflict', 'the file of this bot cannot be read', { bot: slug });
  const { recipe, removed } = recipeOf(r, {
    ...{ bot, space, view, includeNotes: false, now: o.now, redactor: o.redactor, mayHear: o.mayHear },
  });
  const left = new Map<string, number>();
  const leave = (kind: string, n = 1): void => void left.set(kind, (left.get(kind) ?? 0) + n);
  for (const { kind, count } of removed) leave(WHY_A_TASK_STAYS.has(kind) ? 'skill' : kind, count);
  const scrub = new Scrub(factsOf(r));

  const soul = scrub.text(recipe.profile.soul).trim();
  if (isOnlyGaps(soul))
    throw new XinuError(
      'conflict',
      'nothing of what this bot is told can be shared. Write what it does under “How it works” and try again',
      { reason: 'nothing_to_share', bot: slug },
    );
  const name = cut(scrub.line(recipe.profile.name), MAX_NAME);
  const role = scrub.line(recipe.profile.role ?? '');
  const { primary } = file.model;
  const model = primary === undefined ? undefined : `${primary.provider}/${primary.model}`;
  const tools = rights.allow ?? ASKS_ALL;
  for (const t of tools) if (!mayAsk(t)) leave(t.startsWith('mcp:') ? 'connection' : 'tool');
  const { shape, colour } = lookOf(slug, file.look);

  const skills = recipe.skills.flatMap((s): SharedSkill[] => {
    const text = (path: string): string | undefined => s.files.find((f) => f.path === path)?.text;
    for (const f of s.files) if (!['SKILL.md', 'task.json'].includes(f.path)) leave('skill_file');
    const made = skillFrom(s.name, text('SKILL.md') ?? '', text('task.json'), scrub);
    if (made === null) leave('skill');
    return made === null ? [] : [made];
  });
  const routines = recipe.automations.flatMap(({ slug: job, automation }): SharedRoutine[] => {
    const made = routineFrom(job, automation, scrub);
    if (made === null) leave('routine');
    return made === null ? [] : [made];
  });
  const starters = startersOf(r, o, space, scrub);
  // What of its first note goes is no note that stays.
  if (starters.length > 0 && (left.get('note') ?? 0) > 0) leave('note', -1);
  const made: Blueprint = {
    v: VERSION,
    name: isLine(name, MAX_NAME) && !hasGap(name) ? name : 'Shared bot',
    role: isOnlyGaps(role) ? '' : cut(role, LIMITS.role),
    look: { ...(shape === '' ? {} : { shape }), ...(colour === '' ? {} : { colour }) },
    soul: `${cut(soul, LIMITS.soul - 1)}\n`,
    ...(isModelName(model) && scrub.line(model) === model ? { model } : {}),
    starters,
    tools: [...new Set(tools.filter(mayAsk))].slice(0, LIMITS.tools),
    skills: skills.slice(0, LIMITS.skills),
    routines: routines.slice(0, LIMITS.routines),
  };
  for (const [kind, all, most] of [
    ['skill', skills, LIMITS.skills],
    ['routine', routines, LIMITS.routines],
  ] as const)
    for (let n = most; n < all.length; n++) leave(kind);
  if (recipe.memory.core.trim() !== '') leave('memory');
  if (file.look?.picture !== undefined) leave('picture');
  return { bot: readBlueprint(blueprintJson(made)).bot, leftOut: leftWords(left, scrub) };
}

/** Of `taskToShare`: why one does not leave. */
const WHY_A_TASK_STAYS: ReadonlySet<string> = new Set(['memory', 'address', 'value']);

const STARTERS_NOTE = 'getting-started';
/**
 * The lines of a list in the note with which a bot begins: what somebody could ask first. It is read past `recipeOf`, which
 * was told to leave every note, so what keeps any other note here keeps this one too: that it is sensitive, of the other
 * space, from outside or nothing that this device may know of.
 */
function startersOf(r: Reader, { bot, view, mayHear }: ShareParts, space: string, scrub: Scrub): string[] {
  const path = `bots/${bot.slug}/notes/${STARTERS_NOTE}.md`;
  if (!mayHear(path) || originsOf(r, path).includes('untrusted')) return [];
  const note = view.read(path);
  if (note === null || whyNoteStays(note, space) !== null) return [];
  return bodyOf(note)
    .split('\n')
    .flatMap((line) => /^\s*[-*] +(\S.*)$/.exec(line)?.[1] ?? [])
    .map((line) => cut(scrub.line(line), LIMITS.starter))
    .filter((line) => line !== '' && !hasGap(line))
    .slice(0, LIMITS.starters);
}
/** The note that holds them on the other side. */
export const startersNote = (starters: readonly string[]): { name: string; text: string }[] =>
  starters.length === 0
    ? []
    : [{ name: STARTERS_NOTE, text: `What to ask first:\n\n${starters.map((s) => `- ${s}`).join('\n')}\n` }];

/** Null: it cannot go. A task was made ready to travel by `recipeOf`, which refuses one that says something of its owner. */
function skillFrom(name: string, text: string, task: string | undefined, scrub: Scrub): SharedSkill | null {
  if (scrub.line(name) !== name) return null;
  if (task !== undefined) {
    const json = JSON.parse(task) as Json;
    if (!isObject(json)) return null;
    // What was learned on the sites is proved on one installation alone, and no other one takes it.
    const plain = Object.fromEntries(Object.entries(json).filter(([field]) => field !== 'learned'));
    // Code made its id and its day, and they hold as many figures as an account has.
    const { id, taughtAt, ...said } = plain;
    void [id, taughtAt];
    const words = JSON.stringify(said);
    return scrub.text(words) === words ? { name, task: sharedTask(plain, name, 'a skill') } : null;
  }
  let front: Record<string, unknown>;
  try {
    front = frontOf(text);
  } catch {
    return null;
  }
  const said = front['description'];
  const description = typeof said === 'string' ? cut(scrub.line(said), 1000) : '';
  const body = scrub.text(bodyOf(text)).trim();
  // One without the line that says when it is meant is never found, and a long one is not cut in the middle.
  return description === '' || hasGap(description) || body === '' || [...body].length >= LIMITS.skill
    ? null
    : { name, description, text: `${body}\n` };
}

/** Null: it starts by something of this installation, runs code, or is no prompt. */
function routineFrom(slug: string, job: JsonObject, scrub: Scrub): SharedRoutine | null {
  const { trigger, prompt, tools, name } = job;
  const isPlain = ['gate', 'script', 'job', 'task', 'brief', 'acts'].every((k) => job[k] === undefined);
  if (!isPlain || typeof prompt !== 'string' || !isObject(trigger)) return null;
  const { kind, expr, nth, step } = trigger;
  if (kind !== 'cron' || typeof expr !== 'string' || scrub.line(slug) !== slug) return null;
  const words = scrub.text(prompt).trim();
  if (isOnlyGaps(words) || [...words].length > LIMITS.prompt) return null;
  return {
    ...{ slug, prompt: words, cron: expr.trim().replaceAll(/\s+/g, ' ') },
    name: cut(scrub.line(typeof name === 'string' ? name : slug), LIMITS.routine) || slug,
    ...(Array.isArray(nth) ? { nth: nth as number[] } : {}),
    ...(isObject(step) ? { step: step as unknown as NonNullable<SharedRoutine['step']> } : {}),
    tools: (Array.isArray(tools) ? tools : [])
      .filter((t): t is string => typeof t === 'string' && mayUse(t))
      .slice(0, LIMITS.tools),
  };
}

const some = (n: number, one: string, many: string): string => (n === 1 ? `1 ${one}` : `${n} ${many}`);
/** By the kinds of `recipeOf` and of the scrubber. A kind without words of its own is told as a part. */
const WORDS: Readonly<Record<string, (n: number) => string>> = {
  memory: () => 'Its memory',
  note: (n) => some(n, 'note', 'notes'),
  sensitive: (n) => some(n, 'private note', 'private notes'),
  journal: () => 'Its journal',
  correction: () => 'Your corrections',
  picture: () => 'Its picture',
  connection: (n) => some(n, 'connected service', 'connected services'),
  tool: (n) => some(n, 'tool that a shared bot does not get', 'tools that a shared bot does not get'),
  system: () => 'Its systems',
  skill: (n) => some(n, 'skill', 'skills'),
  skill_file: (n) => some(n, 'file of a skill', 'files of skills'),
  routine: (n) => some(n, 'routine that only works here', 'routines that only work here'),
  routine_of_task: (n) => some(n, 'routine that only works here', 'routines that only work here'),
  other_space: (n) => some(n, 'part from your other space', 'parts from your other space'),
  untrusted: (n) => some(n, 'text that came from outside', 'texts that came from outside'),
};
const TAKEN: Readonly<Record<Private, (n: number) => string>> = {
  vault: () => 'What stood for something in your vault',
  secret: (n) => some(n, 'password, key or code', 'passwords, keys or codes'),
  path: (n) => some(n, 'place on your Mac', 'places on your Mac'),
  private_link: (n) => some(n, 'private link', 'private links'),
  address: (n) => some(n, 'address or number', 'addresses or numbers'),
  id: (n) => some(n, 'internal id', 'internal ids'),
  memory_line: (n) => some(n, 'line about you', 'lines about you'),
};
function leftWords(left: ReadonlyMap<string, number>, scrub: Scrub): string[] {
  // The copy has taken the secrets out before, and each that stood in a text which goes has left its mark there.
  const secrets = Math.max(0, (left.get('secret') ?? 0) - scrub.count('secret'));
  const others = [...left].filter(([kind]) => WORDS[kind] === undefined && kind !== 'secret');
  const count = others.reduce((sum, [, n]) => sum + n, secrets);
  return [
    ...Object.entries(WORDS).flatMap(([kind, say]) => {
      const n = left.get(kind) ?? 0;
      return n === 0 ? [] : [say(n)];
    }),
    ...Object.entries(TAKEN).flatMap(([kind, say]) => {
      const n = scrub.count(kind as Private);
      return n === 0 ? [] : [say(n)];
    }),
    ...(count === 0 ? [] : [some(count, 'other part', 'other parts')]),
  ];
}

/** As an app and a command line show it. `skills`: as they stand in the folder of the bot that it makes. */
export function shownOf(b: Blueprint, skills: readonly { name: string; text: string }[]): SharedBot {
  return {
    ...{ name: b.name, role: b.role, look: lookOf(b.name, b.look), instructions: b.soul },
    ...(b.model === undefined ? {} : { model: b.model }),
    ...{ starters: b.starters, tools: b.tools, skills: [...skills] },
    routines: b.routines.map(({ name, prompt, cron, nth, step }) => {
      const more = { ...(nth === undefined ? {} : { nth }), ...(step === undefined ? {} : { step }) };
      const when =
        cronWords(cron, more) ?? whenWords({ kind: 'cron', expr: cron, tz: 'owner', ...more }, 'UTC');
      return { name, when, prompt };
    }),
  };
}
