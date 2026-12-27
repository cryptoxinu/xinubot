import type { Json, ProposedLine } from '@xinu/proto';
import { withFront } from '../bots/front-matter.ts';
import { hunksOf, linesOf } from '../bots/git/lines.ts';
import { requirePath } from '../bots/home-paths.ts';
import type { HomeFile } from '../bots/home-repo.ts';
import { metadataOf, skillFront } from '../bots/skill-front.ts';
import { XinuError } from '../errors.ts';
import { NotPlain } from '../plain-yaml.ts';
import { SKILL_FILE, isSkillName, readSkill, requireSize } from './folder.ts';
import { hasUnshown, hidesNothing } from './hidden.ts';
import { sitesIn } from './find.ts';
import { listed } from './listed.ts';
import { hasPlainName, newScripts } from './scripts.ts';
import type { ListedSkill, SkillFiles } from './types.ts';

/** What a bot asks for with `skill_admin.propose`. */
export interface SkillProposal {
  change: 'create' | 'edit' | 'retire';
  scope: 'bot' | 'shared';
  name: string;
  /** Of an edit and of a retirement: the digest that the bot last read. */
  baseDigest?: string;
  files?: { path: string; content: string }[];
  removed?: string[];
  reason: string;
  example?: { input: string; expected: string };
  /** Ids of runs and of messages. */
  evidence?: string[];
}
export interface PlannedChange {
  /** The skill as it would be; of a retirement, as it is. */
  skill: ListedSkill;
  before: SkillFiles;
  after: SkillFiles;
  /** What is written, by the paths of `home/`. Nothing for a retirement. */
  files: HomeFile[];
  /** Those whose bytes are new. */
  scripts: string[];
  /** The tools that it names and did not name before. */
  tools: string[];
  /** It could be used where it is not used now, which takes a signature. */
  isWider: boolean;
  /** The owner has switched it on by their signature, and it stays on with this text. */
  staysOn: boolean;
  /** What the owner is told beside the text, in words of ours. */
  notes: string[];
}
/** Whether a skill is used now, as its setting has it and not only its text. */
export interface Switched {
  isOn: boolean;
  /** The owner has switched it on by a signature that holds for the text that it has now. */
  isSigned: boolean;
}

const wrong = (field: string, why: string): never => {
  throw new XinuError('invalid_argument', why, { field });
};
const OWN_ONE = 'You may propose a new one of your own, with change create and scope bot.';
export const refused = (why: string): never => {
  throw new XinuError('policy_blocked', `${why} ${OWN_ONE}`);
};
/** What the owner taught by saying so, in the folder of a task. Only what they say changes it (R-382). */
const TASK_FILE = 'task.json';
const isOfTask = (path: string): boolean => path === TASK_FILE || path.startsWith('sites/');
const textOf = (data: Uint8Array | undefined): string => new TextDecoder().decode(data ?? new Uint8Array());

/**
 * What a proposal would make of a skill, or why it may not be made. It reads nothing and writes nothing. `space`: that
 * of the run. `tainted`: something from outside was read before. `switched`: how the skill is now, by its setting.
 */
export function planned(
  ask: SkillProposal,
  o: {
    folder: string;
    key: string;
    before: SkillFiles;
    space: string;
    tainted: boolean;
    switched: Switched;
  },
): PlannedChange {
  if (!isSkillName(ask.name)) wrong('name', 'a name has small letters, digits and single hyphens');
  const { before } = o;
  if (before.has(TASK_FILE)) refused('The owner taught this one, and it changes by their own words alone.');
  if (ask.change === 'retire') return retired(ask, o);
  if (ask.example === undefined)
    return wrong('example', 'show with an example what goes in and what should come out');
  const after = applied(ask, before);
  const main = after.get(SKILL_FILE);
  if (main === undefined) return wrong('files', `there has to be a ${SKILL_FILE}`);
  const isEdit = ask.change === 'edit';
  const was = textOf(before.get(SKILL_FILE));
  const text = isEdit ? switchedAs(was, textOf(main)) : forSpace(textOf(main), o.space);
  after.set(SKILL_FILE, Buffer.from(text));
  requireSize(
    after.size,
    [...after.values()].reduce((n, d) => n + d.byteLength, 0),
  );
  const skill = read(after, ask, o.key);
  if (!isEdit && skill.off === true) wrong('files', 'one that is off from the start would do nothing');
  if (!hidesNothing(skill.hidden) || [...after.values()].some((d) => hasUnshown(textOf(d))))
    wrong('files', 'it holds characters or comments that nobody sees on a screen; take them out');
  if (isEdit) requireNotWider(read(before, ask, o.key), skill);

  const scripts = newScripts(before, after);
  for (const path of scripts)
    if (!hasPlainName(path))
      wrong('files', 'the name of a script has letters, digits, dots and hyphens only');
  const had = new Set(toolsIn(before));
  const tools = toolsIn(after).filter((name) => !had.has(name));
  if (o.tainted && (scripts.length > 0 || tools.length > 0))
    refused(
      'You have read something from outside in this chat, so what you propose here brings no script and asks for no more tools.',
    );
  const names = [...new Set([...before.keys(), ...after.keys()])].sort(mainFirst);
  const files = names.flatMap((name): HomeFile[] => {
    const [was, is] = [before.get(name), after.get(name)];
    if (was !== undefined && is !== undefined && Buffer.from(was).equals(Buffer.from(is))) return [];
    return [{ path: `${o.folder}/${name}`, text: is === undefined ? null : textOf(is) }];
  });
  if (files.length === 0) throw new XinuError('conflict', 'nothing would change', { reason: 'unchanged' });
  const isWider = isEdit && isUsedMore(was, text);
  const staysOn = isEdit && o.switched.isSigned && !isWider && !o.tainted;
  const notes = isEdit
    ? notesOf({ was, wanted: textOf(main), isWider, tainted: o.tainted, switched: o.switched })
    : [];
  return { skill, before, after, files, scripts, tools, isWider, staysOn, notes };
}

function retired(ask: SkillProposal, o: { before: SkillFiles; key: string }): PlannedChange {
  for (const field of ['files', 'removed'] as const)
    if ((ask[field] ?? []).length > 0) wrong(field, 'nothing is changed or deleted when it is retired');
  const { before } = o;
  const none = { files: [], scripts: [], tools: [], isWider: false, staysOn: false, notes: [] };
  return { skill: read(before, ask, o.key), before, after: before, ...none };
}

const mainFirst = (a: string, b: string): number =>
  Number(b === SKILL_FILE) - Number(a === SKILL_FILE) || (a < b ? -1 : 1);

function read(files: SkillFiles, { scope, name }: SkillProposal, key: string): ListedSkill {
  return listed(files, {
    origin: scope,
    source: scope,
    key: key.slice(0, -name.length - 1),
    folder: name,
    trusted: true,
  });
}

/** The files after the change. */
function applied(ask: SkillProposal, before: SkillFiles): Map<string, Uint8Array> {
  const { files = [], removed = [], change, name } = ask;
  const after = new Map(before);
  const named = [...files.map((f) => f.path), ...removed];
  if (named.length === 0) wrong('files', 'say what is in it');
  if (new Set(named).size < named.length) wrong('files', 'a file is named twice');
  for (const path of named) {
    if (isOfTask(path)) refused('Such a file belongs to what the owner taught.');
    if (path !== SKILL_FILE && path.toLowerCase() === SKILL_FILE.toLowerCase())
      wrong('files', `it is called ${SKILL_FILE}`);
    // The scope makes no difference to which paths there are.
    requirePath(`skills/${name}/${path}`);
  }
  for (const path of removed) {
    if (path === SKILL_FILE) wrong('removed', `without ${SKILL_FILE} it is gone; propose to retire it`);
    if (change === 'create' || !after.delete(path)) wrong('removed', 'there is no such file in it');
  }
  for (const { path, content } of files) after.set(path, Buffer.from(content));
  return after;
}

/** The text of a new skill, for the space in which it was thought of. Only the owner widens it (rule 15). */
function forSpace(text: string, space: string): string {
  const marked = withKeys(text, [[['metadata', 'xinu-spaces'], space]]);
  const now = readSkill(marked).spaces;
  return now.length === 1 && now[0] === space ? marked : unclear();
}
const unclear = (): never =>
  wrong('files', 'the lines above the text are not plain YAML: put a sentence with a colon in quotes');
type Path = readonly string[];
/** The text with these keys above it, and nothing else of it changed. Undefined takes one away. */
function withKeys(text: string, keys: readonly (readonly [Path, Json | undefined])[]): string {
  const said = readSkill(text); // It throws for a text that is none.
  if (keys.length === 0) return text;
  try {
    const metadata = skillFront(text)?.front['metadata'];
    if (
      metadata !== undefined &&
      metadata !== null &&
      (typeof metadata !== 'object' || Array.isArray(metadata))
    )
      wrong('files', 'metadata has lines of its own below it');
    const marked = keys.reduce((all, [path, value]) => withFront(all, path, value), text);
    const now = readSkill(marked, said.name);
    return now.body === said.body && now.description === said.description ? marked : unclear();
  } catch (e) {
    if (e instanceof NotPlain) return unclear();
    throw e;
  }
}

/** What keeps a skill from being used. Only the owner turns that on or off, in its settings. */
const SWITCHES: readonly Path[] = [['metadata', 'xinu-enabled'], ['disable-model-invocation']];
/** When it is meant, and when it is not. One that an edit leaves out was forgotten and not taken away. */
const TIMES: readonly Path[] = [
  ['metadata', 'xinu-when'],
  ['metadata', 'xinu-not-for'],
];
function keyAt(text: string, [first = '', second]: Path): Json | undefined {
  const front = skillFront(text)?.front ?? {};
  return (second === undefined ? front[first] : metadataOf(front)[second]) as Json | undefined;
}
const isKept = (was: string, now: string, path: Path): boolean =>
  JSON.stringify(keyAt(was, path)) === JSON.stringify(keyAt(now, path));

/** The new text of an edit, switched as the old one is, whatever the edit says of it. */
function switchedAs(was: string, text: string): string {
  readSkill(text);
  const lost = [
    ...SWITCHES.filter((path) => !isKept(was, text, path)),
    ...TIMES.filter((path) => keyAt(text, path) === undefined && keyAt(was, path) !== undefined),
  ];
  return withKeys(
    text,
    lost.map((path) => [path, keyAt(was, path)] as const),
  );
}
/**
 * Whether it could be picked up where it is not now: by another description, one more occasion, one exception less, or one
 * more site in its steps. The finder takes no other word of these steps for a reason to use it (`About.isFixed`).
 */
export function isUsedMore(was: string, now: string): boolean {
  const [a, b] = [readSkill(was), readSkill(now)];
  const isIn = (all: readonly string[]) => (x: string) => all.some((y) => y.trim() === x.trim());
  return (
    sentenceOf(was) !== sentenceOf(now) ||
    !b.when.every(isIn(a.when)) ||
    !a.notFor.every(isIn(b.notFor)) ||
    !sitesIn(b.body).every(isIn(sitesIn(a.body)))
  );
}
/** What will really hold once the owner has taken it, by the setting of the skill and not by what the edit says of it. */
function notesOf(o: {
  was: string;
  wanted: string;
  isWider: boolean;
  tainted: boolean;
  switched: Switched;
}): string[] {
  const { was, wanted, isWider, tainted, switched } = o;
  const { off, onlyByName } = readSkill(was);
  const isTouched = SWITCHES.some((path) => !isKept(was, wanted, path));
  // Its text says off, so it is on by a signature that was about the text that it has now.
  const isOnBySignature = switched.isOn && off;
  return [
    ...(switched.isOn ? [] : ['It is switched off and stays so. Only you turn it on, in its settings.']),
    ...(onlyByName ? ['It is still used only when it is called by its name.'] : []),
    ...(isOnBySignature && !tainted && isWider
      ? ['It goes off with this change, until you turn it on again in its settings.']
      : isOnBySignature && tainted
        ? ['It stays switched on if you sign this change. With a yes alone it goes off.']
        : isOnBySignature || (isTouched && switched.isOn && !onlyByName)
          ? ['It stays switched on, as it is now.']
          : []),
    ...(isWider ? ['It would be used at other times than now, so it takes your signature.'] : []),
  ];
}

/** No space named is every space. */
function requireNotWider(before: ListedSkill, after: ListedSkill): void {
  if (before.spaces.length === 0) return;
  if (after.spaces.length === 0 || after.spaces.some((s) => !before.spaces.includes(s)))
    refused('Only the owner lets it be used in another space.');
}

/** The tools that it asks for, in either of the two places where a skill names them. */
function toolsIn(files: SkillFiles): string[] {
  const main = files.get(SKILL_FILE);
  if (main === undefined) return [];
  const front = skillFront(textOf(main))?.front ?? {};
  const named = [front['allowed-tools'], metadataOf(front)['xinu-tools']].flat();
  return [
    ...new Set(
      named.flatMap((v: unknown) => {
        if (v === undefined || v === null) return [];
        // `Bash(git log:*)` is one name with a space in it.
        return typeof v === 'string' ? (v.match(/[^\s,(]+(?:\([^)]*\))?/g) ?? []) : ['?'];
      }),
    ),
  ];
}

const MOST_LINES = 200;
const MOST_CHARS = 1000;
/**
 * The words of the skill as a reader needs them, with what is new and what goes. The keys above the text are not among
 * them, except for its description: when others of them change, or a file that is no plain text, `isCut` says that there
 * is more. Of a skill that is new nothing is marked, for all of it is.
 */
export function linesFor({ before, after, files, notes }: PlannedChange): {
  text: ProposedLine[];
  isCut?: true;
} {
  const isNew = before.size === 0;
  const paths = files.length === 0 ? [SKILL_FILE] : files.map((f) => nameIn(f.path));
  const words = (from: SkillFiles, path: string): string[] => {
    const text = textOf(from.get(path));
    if (path !== SKILL_FILE || text === '') return linesOf(text);
    const { body } = readSkill(text);
    return linesOf(`${sentenceOf(text)}\n\n${body}\n`);
  };
  const all = paths
    .filter(isShown)
    .flatMap((path) => {
      const [a, b] = [words(before, path), words(after, path)];
      return isNew ? b.map((text): ProposedLine => ({ text })) : marked(a, b);
    })
    .map((l) => ({ ...l, text: l.text.replace(/\n$/, '') }));
  const isLong =
    all.length > MOST_LINES ||
    all.some((l) => l.text.length > MOST_CHARS) ||
    paths.some((path) => !isShown(path)) ||
    keysAbove(before) !== keysAbove(after);
  const text = all
    .slice(0, MOST_LINES)
    .map((l) => ({ ...l, text: l.text.slice(0, MOST_CHARS).toWellFormed() }));
  if (notes.length > 0) text.push({ text: '' }, ...notes.map((note) => ({ text: note })));
  return isLong ? { text, isCut: true } : { text };
}
/**
 * Every line of every file that is written, with the keys above the text and what goes: nothing is cut, and nothing is
 * left to be told. Of a retirement it is the text that is not used any more.
 */
export function wholeChange({ before, after, files }: PlannedChange): string {
  const sign = { added: '+', gone: '-' } as const;
  const paths = files.length === 0 ? [SKILL_FILE] : files.map((f) => nameIn(f.path));
  return paths
    .map((path) => {
      const [a, b] = [before, after].map((from) => linesOf(textOf(from.get(path))));
      const lines = marked(a ?? [], b ?? []).map(
        (l) => `${l.mark === undefined ? ' ' : sign[l.mark]} ${l.text.replace(/\n$/, '')}`,
      );
      return [`${path}${after.has(path) ? '' : ' is deleted'}:`, ...lines].join('\n');
    })
    .join('\n\n');
}
/** The path of a file inside its skill. */
const nameIn = (path: string): string => path.replace(/^(?:bots\/[^/]+\/)?skills\/[^/]+\//, '');
const isShown = (path: string): boolean => /\.(?:md|txt)$/i.test(path);
/** What stands above the text besides its name, its description and the space that code writes there. */
function keysAbove(files: SkillFiles): string {
  const { name, description, metadata, ...more } = skillFront(textOf(files.get(SKILL_FILE)))?.front ?? {};
  void [name, description];
  const { 'xinu-spaces': space, ...rest } = metadataOf({ metadata });
  void space;
  return JSON.stringify([more, rest]);
}
/** Its whole description, of which the finder uses less. */
const sentenceOf = (text: string): string => {
  const said = skillFront(text)?.front['description'];
  return typeof said === 'string' ? said.trim().replace(/\s*\n\s*/g, ' ') : '';
};
function marked(a: readonly string[], b: readonly string[]): ProposedLine[] {
  const out: ProposedLine[] = [];
  let at = 0;
  for (const h of hunksOf(a, b)) {
    out.push(...a.slice(at, h.from).map((text) => ({ text })));
    out.push(...a.slice(h.from, h.to).map((text) => ({ text, mark: 'gone' as const })));
    out.push(...h.lines.map((text) => ({ text, mark: 'added' as const })));
    at = h.to;
  }
  return [...out, ...a.slice(at).map((text) => ({ text }))];
}
