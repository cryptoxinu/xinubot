import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding } from '../lib.ts';
import { byVersion, releasesIn } from '../released/versions.ts';

/** Where a lane says what the owner gets from it, one file for each, so that two lanes never write the same one. */
export const NEXT = 'releases/next';
export const NOTES = 'notes.json';
/** As much as `release.json` can hold (`ReleaseEntry` in the protocol). */
const MOST = 4000;
const [MOST_SENTENCES, MOST_WORDS] = [3, 20];

export interface Note {
  /** `owner`, a starter bot, `skill/<name>`, or `none` for a branch that changes nothing the owner would see. */
  for: string;
  /** The branch that it is about, when it was written after that branch was merged. */
  branch?: string;
  /** It repairs a fault in safety: the owner is told of that release at once, and not in the morning (R-568). */
  safety?: true;
  text: string;
}

/** `for: owner`, perhaps `branch: <name>` and `safety: yes`, an empty line, and the words. */
export function readNote(content: string): Note | null {
  const [head = '', ...rest] = content.trim().split(/\r?\n\r?\n/);
  const fields = new Map<string, string>();
  for (const line of head.split(/\r?\n/)) {
    const [, name, value] = /^(for|branch|safety): (\S+)$/.exec(line.trim()) ?? [];
    if (name === undefined || value === undefined || fields.has(name)) return null;
    fields.set(name, value);
  }
  const [who, branch, safety] = [fields.get('for'), fields.get('branch'), fields.get('safety')];
  if (safety !== undefined && (safety !== 'yes' || who === 'none')) return null;
  const text = rest.join('\n\n').replaceAll(/\s+/g, ' ').trim();
  if (who === undefined || text === '') return null;
  return {
    for: who,
    ...(branch === undefined ? {} : { branch }),
    ...(safety === undefined ? {} : { safety: true }),
    text,
  };
}

/** What is wrong with the words. They are read by somebody who has never seen our code or our plan. */
const WRONG: readonly [string, RegExp][] = [
  ['names a lane, a rule or an entry of the plan', /\b(?:[A-Z]{1,4}-\d+|L\d+[a-z]?|CHANGES \d+)\b/],
  ['names a file or a path', /\b[\w-]+\.(?:ts|swift|md|json|ya?ml|sh|sql)\b|\w\/\w|\B\/\w/],
  ['has a word of our code', /`|\w_\w|\b(?!(?:i(?:Phone|Pad|OS|Cloud|Message)|macOS)\b)[a-z]+[A-Z]\w*/],
  [
    'has a word of our code',
    /\b(?:daemon|xinud|xinu-place|schema|migration|endpoint|commit|repository|refactor\w*)\b/i,
  ],
  ['has a dash', /[\u2013\u2014]| - /],
];

export function faultsOf({ text }: Note): string[] {
  const faults = new Set(WRONG.filter(([, pattern]) => pattern.test(text)).map(([why]) => why));
  const sentences = text.split(/(?<=[.!?])\s+/);
  if (sentences.length > MOST_SENTENCES) faults.add(`has more than ${MOST_SENTENCES} sentences`);
  if (sentences.some((s) => s.split(/\s+/).length > MOST_WORDS))
    faults.add(`has a sentence with more than ${MOST_WORDS} words`);
  return [...faults];
}

/** For whom a note can be. */
const forWhom = (root: string): Set<string> => {
  const names = (folder: string): string[] =>
    existsSync(join(root, folder)) ? readdirSync(join(root, folder)) : [];
  return new Set([
    ...['owner', 'none'],
    ...names('recipes/bots').map((name) => name.replace('.xinu-recipe.json', '')),
    ...names('recipes/skills').map((name) => `skill/${name}`),
  ]);
};

/** The notes that wait for the next release, by their file. */
export function waiting(root: string): { file: string; note: Note | null }[] {
  const folder = join(root, NEXT);
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .sort()
    .map((name) => ({ file: `${NEXT}/${name}`, note: readNote(readFileSync(join(folder, name), 'utf8')) }));
}

export function checkNotes(root: string): Finding[] {
  const known = forWhom(root);
  return waiting(root).flatMap(({ file, note }) => {
    const say = (why: string): Finding => ({ rule: 'release-note', file, note: why });
    if (!file.endsWith('.md') || note === null) return [say('it is no note: see docs/MAINTAIN.md')];
    // Why a branch brings nothing is read by a builder.
    if (note.for === 'none') return [];
    return [
      ...(known.has(note.for) ? [] : [say(`nobody is called ${note.for}`)]),
      ...faultsOf(note).map((why) => say(`it ${why}`)),
    ];
  });
}

/** What the owner calls a bot or a skill that a note is for. */
export function nameOf(root: string, who: string): string {
  if (who.startsWith('skill/')) return `The skill "${who.slice('skill/'.length).replaceAll('-', ' ')}"`;
  const file = join(root, 'recipes/bots', `${who}.xinu-recipe.json`);
  // A starter bot that is gone meanwhile is still in the notes of an older release.
  if (!existsSync(file)) return who;
  return (JSON.parse(readFileSync(file, 'utf8')) as { profile: { name: string } }).profile.name;
}

export interface Told {
  version: string;
  notes: Note[];
}
/** What each kept release told, the newest first. */
export const toldBefore = (root: string): Told[] =>
  releasesIn(root).flatMap((version) => {
    const file = join(root, 'releases', version, NOTES);
    return existsSync(file) ? [{ version, notes: JSON.parse(readFileSync(file, 'utf8')) as Note[] }] : [];
  });

/** The newest version that repairs a fault in safety. Whoever runs an older one is told of it once. */
export const safetyOf = (told: readonly Told[]): string | undefined =>
  told
    .filter(({ notes }) => notes.some((n) => n.safety === true))
    .map(({ version }) => version)
    .sort(byVersion)[0];

/**
 * Whether a release has told a note already. One that a repair took along with its commit still lies on `main` among
 * those that wait.
 */
export function wasTold(root: string): (note: Note) => boolean {
  const textOf = (n: Note): string => JSON.stringify([n.for, n.text]);
  const told = new Set(toldBefore(root).flatMap(({ notes }) => notes.map(textOf)));
  return (note) => told.has(textOf(note));
}

/**
 * The words that go out with a release. Those of the releases before it follow, as far as there is room, since an owner
 * may have skipped some. What does not fit is left out as a whole, and never in the middle of a sentence.
 */
export function wordsOf(told: readonly Told[], nameOf: (who: string) => string): string {
  const lines = ({ version, notes }: Told, isFirst: boolean): string => {
    const its = [...notes].sort((a, b) => Number(b.for === 'owner') - Number(a.for === 'owner'));
    const words = its.map((n) => (n.for === 'owner' ? `- ${n.text}` : `- ${nameOf(n.for)}: ${n.text}`));
    return [...(isFirst ? [] : [`**In ${version}**`]), ...words].join('\n');
  };
  let text = '';
  for (const [i, one] of [...told].sort((a, b) => byVersion(a.version, b.version)).entries()) {
    const more = `${i === 0 ? '' : '\n\n'}${lines(one, i === 0)}`;
    if (text.length + more.length > MOST) break;
    text += more;
  }
  return text;
}
