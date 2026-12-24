import type { Json } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Redactor } from '../ports.ts';
import { put } from './chip.ts';
import { type Found, KINDS, isSecretField } from './kinds.ts';
import { recognise, recogniseProgram } from './recognise.ts';

/*
 * The files under `home/`. They are read into prompts and sent to models as they are, so what the vault would take out
 * of a message stands in none of them (R-311). Only reading is here; the gateway seals.
 */

/** Files of words. In any other, and in a skill, a word beside a number is a line of a program or of its manual. */
const WORDS = /^(?!(?:.*\/)?(?:skills|automations)\/).*\.(?:md|markdown|txt|ya?ml|json)$/i;

/** Reads a file of `home/` as the owner's words, or as a program. */
export const readingOf = (path: string): ((text: string) => Found[]) =>
  WORDS.test(path) ? recognise : recogniseProgram;

type Kept = Pick<Redactor, 'isKept'>;

/** The values of a file, without those that the owner has put back in it. */
export const valuesIn = (redactor: Kept, path: string, text: string): Found[] =>
  readingOf(path)(text).filter((f) => isSecretField(f.kind, f.field) && !redactor.isKept(text, f, path));

/** The text as a prompt may hold it: each value is named and not said. */
export function masked(redactor: Kept, path: string, text: string): string {
  const found = valuesIn(redactor, path, text);
  if (found.length === 0) return text;
  return put(
    text,
    found.map(({ start, end, kind }) => ({ start, end, text: KINDS[kind].short })),
    [],
  ).text;
}

/** For whoever writes a file without the owner: a value is not theirs to keep, and nothing is written. */
export function requireNoValue(redactor: Kept, path: string, text: string): void {
  if (valuesIn(redactor, path, text).length > 0)
    throw new XinuError(
      'invalid_argument',
      'This text holds a password, a code or a number that belongs in the vault and not in a file. Leave it out.',
      { reason: 'secret', path },
    );
}

/** The same for what a proposal would put in force: files by their paths, and every other text by itself. */
export function requireNoValueIn(redactor: Kept, v: Json, target: string): void {
  if (typeof v === 'string') requireNoValue(redactor, target, v);
  else if (Array.isArray(v)) for (const x of v) requireNoValueIn(redactor, x, target);
  else if (typeof v === 'object' && v !== null) {
    const path = typeof v['path'] === 'string' ? v['path'] : target;
    for (const [name, x] of Object.entries(v)) if (name !== 'path') requireNoValueIn(redactor, x, path);
  }
}

/** What a stand-in is in a file: it has no range there, so its words say which one it is. */
export const STAND_INS = /\[vault: [^\][\n]{0,400}\]/g;
export const standInsOf = (text: string): string[] => [...text.matchAll(STAND_INS)].map((m) => m[0]);

/** A line of YAML whose value is not in quotes. */
const PLAIN_VALUE = /^(\s*(?:- +)?(?:[\w-]+: +)?)([^\s"'|>#&*!%@`{].*?)[ \t]*$/;
/** The colon in a stand-in ends a name in YAML, so a value that holds one goes into quotes. */
export const quoted = (path: string, text: string): string =>
  !/\.ya?ml$/i.test(path)
    ? text
    : text
        .split('\n')
        .map((line) => {
          const m = line.includes('[vault: ') ? PLAIN_VALUE.exec(line) : null;
          return m === null ? line : `${m[1] ?? ''}${JSON.stringify(m[2] ?? '')}`;
        })
        .join('\n');
