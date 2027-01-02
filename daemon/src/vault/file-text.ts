import type { Json } from '@xinu/proto';
import { type Scalar, isScalar, isSeq } from 'yaml';
import { XinuError } from '../errors.ts';
import { NotPlain, plainDocument } from '../plain-yaml.ts';
import type { Redactor } from '../ports.ts';
import { put } from '../redact/edits.ts';
import { remembered } from '../redact/remembered.ts';
import { FIELD_TYPES } from '../trackers/types.ts';
import { type Found, KINDS, isSecretField } from './kinds.ts';
import { recognise, recogniseProgram } from './recognise.ts';

/*
 * The files under `home/`. They are read into prompts and sent to models as they are, so what the vault would take out
 * of a message stands in none of them (R-311). Only reading is here; the gateway seals.
 */

/**
 * Files of words, and the message of a commit. In any other, and in a skill, a word beside a number is a line of a
 * program or of its manual.
 */
const WORDS = /^(?!(?:.*\/)?(?:skills|automations)\/)(?:.*\.(?:md|markdown|txt|ya?ml|json)|COMMIT_EDITMSG)$/i;

/** A skill or an automation is a program around the owner's words: an automation about coming home names the alarm code. */
const MIXED = /^(?:.*\/)?(?:skills|automations)\/.*\.(?:md|markdown|txt|ya?ml|json)$/i;
const FENCED = /^[ \t]{0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]{0,3}\1[^\n]*$|(?![\s\S]))/gm;

/**
 * The file of a tracker says how its rows are told apart and what its fields hold: "key: [order_no]" opens nothing, and
 * "type: select" beside a password is no second one. These words of its form are not read, and all others are.
 */
const TRACKER = /^spaces\/[^/]+\/trackers\/[^/]+\.ya?ml$/;
const FORM = new RegExp(
  [
    String.raw`^[ \t]*(?:- +)?(?:key|fields|options|also|protected|views|columns|where|sort|writers|owner_only):`,
    String.raw`\btype: *(?:${FIELD_TYPES.join('|')})\b(?=[ \t]*(?:[,}]|$))`,
  ].join('|'),
  'gm',
);
const withoutForm = (text: string): string => text.replace(FORM, (m) => ' '.repeat(m.length));
/** Where a field, a view or a part of the file begins. A field called "password" says nothing of the one after it. */
const PART = /^(?:[ \t]*- +(?:\{ *)?name:|\w+:)/gm;
function inTracker(text: string): Found[] {
  const starts = [0, ...[...text.matchAll(PART)].map((m) => m.index), text.length];
  const read = withoutForm(text);
  return starts.slice(1).flatMap((end, i) => {
    const start = starts[i] ?? 0;
    return recognise(read.slice(start, end)).map((f) => ({
      ...f,
      ...{ start: start + f.start, end: start + f.end },
    }));
  });
}

/**
 * A connector that a bot wrote for a maker: its part "key" says how the key is called, where it is deleted and how it is
 * sent, and never holds it. The word "key" there gives nothing beside it away, so each of its four lines is read by itself.
 * The lines of a program that stands in it are read as a program, and all the rest as one. Code writes the file, and only a part that stands as code writes it is taken for this one:
 * no text of the file has a line in it that begins like that.
 */
const CONNECTOR = /^house\/connectors\/own_[a-z0-9_]{1,28}\.json$/;
/** What a maker wants before a key: nothing, or one word and a space. Anything more could be a key itself. */
export const SENT_AS = /^(?:[A-Za-z]{1,20} )?\{key\}$/;
const KEY_PART =
  /(?<=\n) {2}"key": \{\n {4}"label": "(?:[^"\\\n]|\\.)*",\n {4}"removeBy": "(?:[^"\\\n]|\\.)*",\n {4}"header": "(?:[^"\\\n]|\\.)*",\n {4}"value": "(?:[^"\\\n]|\\.)*"\n {2}\}/;
/** Its last part: one line of the file for each line of the program. */
const PROGRAM_PART = /(?<=\n) {2}"code": \{\n(?: {4}.*\n)*? {4}"files": \{\n[\s\S]*$/;
function inConnector(text: string): Found[] {
  const code = PROGRAM_PART.exec(text);
  if (code === null) return inTables(text);
  // A quotation mark is one again, and every place in the text stays where it was.
  const [part] = code;
  const lines = part.replaceAll('\\"', ' "');
  // The space before the mark that ends a value is no part of the value.
  const endOf = (end: number): number => (lines[end] === '"' && part[end - 1] === '\\' ? end - 1 : end);
  return [
    ...inTables(text.slice(0, code.index)),
    ...recogniseProgram(lines).map((f) => ({
      ...f,
      ...{ start: code.index + f.start, end: code.index + endOf(f.end) },
    })),
  ];
}
function inTables(text: string): Found[] {
  const part = KEY_PART.exec(text);
  if (part === null) return recognise(text);
  const [key] = part;
  const end = part.index + key.length;
  const rest = `${text.slice(0, part.index)}${key.replace(/[^\n]/g, ' ')}${text.slice(end)}`;
  const lines = [...key.matchAll(/^ {4}.*$/gm)].flatMap((line): Found[] => {
    const from = part.index + line.index;
    const [, value] = /^ {4}"value": "(.*)"$/.exec(line[0]) ?? [];
    if (value !== undefined && !SENT_AS.test(value)) {
      const start = from + line[0].length - 1 - value.length;
      return value === ''
        ? []
        : [{ start, end: start + value.length, kind: 'key', field: 'key', by: 'form' }];
    }
    return recognise(line[0]).map((f) => ({ ...f, start: from + f.start, end: from + f.end }));
  });
  return [...recognise(rest), ...lines].sort((a, b) => a.start - b.start);
}

/** Reads each line of a part by itself, where what stands in one says nothing of the next. */
const byLine = (part: string, at = 0): Found[] =>
  [...part.matchAll(/^.+$/gm)].flatMap((line) =>
    recognise(line[0]).map((f) => ({
      ...f,
      ...{ start: at + line.index + f.start, end: at + line.index + f.end },
    })),
  );

/**
 * A system that asks a site says how its key is called and where it goes, and never holds it: "Example key" beside the
 * header "X-Api-Key" is no key with its value. So these lines are read one by one, where they have the very form that code
 * writes, and all the rest as a whole.
 */
const SYSTEM = /^bots\/[^/]+\/systems\/[^/]+\/system\.json$/;
const VALUE = String.raw`"(?:[^"\\\n]|\\.)*"`;
const LABEL_LINE = String.raw` {8}"label": ${VALUE}`;
const HEADER_LINES = String.raw` {10}"header": ${VALUE}(?:,\n {10}"prefix": ${VALUE})?| {10}"prefix": ${VALUE},\n {10}"header": ${VALUE}`;
const PLACE_LINES = String.raw` {8}"place": \{\n(?:${HEADER_LINES}| {10}"query": ${VALUE})\n {8}\}`;
const CREDENTIAL_PART = new RegExp(
  String.raw`(?<=\n) {6}"credential": \{\n(?:${LABEL_LINE},\n${PLACE_LINES}|${PLACE_LINES},\n${LABEL_LINE})\n {6}\}`,
  'g',
);
function inSystem(text: string): Found[] {
  const parts = [...text.matchAll(CREDENTIAL_PART)];
  const rest = text.replace(CREDENTIAL_PART, (part) => part.replace(/[^\n]/g, ' '));
  return [...recognise(rest), ...parts.flatMap((p) => byLine(p[0], p.index))].sort(
    (a, b) => a.start - b.start,
  );
}

/**
 * The packages of a system, as code writes them down. The digest of a file that everybody can fetch opens nothing, though
 * it reads like a password, and the name of a package says nothing of the day it came out. Only the digests of a file in
 * this very form are left out; another file is read like any other.
 */
const PINNED = /^bots\/[^/]+\/systems\/[^/]+\/packages\.json$/;
const PINNED_FORM =
  /^\[\n(?: \{\n(?: {2}"(?:name|version|integrity|published|calledAs)": "[^"\\\n]*",?\n| {2}"at": \[\n(?: {3}"[^"\\\n]*",?\n)+ {2}\],?\n)+ \},?\n)+\]\n$/;
const DIGEST = /^ {2}"integrity": "sha512-[A-Za-z\d+/]{86}==",?$/gm;
const inPinned = (text: string): Found[] =>
  PINNED_FORM.test(text) ? byLine(text.replace(DIGEST, (m) => ' '.repeat(m.length))) : recognise(text);

/**
 * A bot says which sign-in a model of it is asked through: "other/plain-1#acc_…". The id of a row of ours opens nothing, but
 * behind a name it reads like a password. Only the id is left out, and only where it ends the whole value of a field that
 * names a model. The name before it is read, and so is all the rest of the file: a remark, a name, and any other field.
 */
const BOT = /^bots\/[^/]+\/BOT\.yaml$/;
const NAMES_MODELS = ['primary', 'fallback', 'background', 'writing', 'vision', 'only'];
const THROUGH = /^(["']?)[a-z0-9][a-z0-9-]{0,63}\/[^\s#"'\\]{1,200}(#acc_[0-9A-HJKMNP-TV-Z]{26})\1$/;
function withoutSignIns(text: string): string {
  if (!text.includes('#acc_')) return text;
  let read = text;
  for (const node of modelNodes(text)) {
    const [start, end] = node.range ?? [0, 0];
    const id = THROUGH.exec(text.slice(start, end))?.[2];
    if (id === undefined) continue;
    const at = text.indexOf(id, start);
    read = read.slice(0, at) + ' '.repeat(id.length) + read.slice(at + id.length);
  }
  return read;
}
/** The values that name a model. A file that is no plain data has none, so all of it is read. */
function modelNodes(text: string): Scalar[] {
  try {
    const { doc } = plainDocument(text);
    return NAMES_MODELS.flatMap((field) => {
      const value = doc.getIn(['model', field], true);
      return (isSeq(value) ? value.items : [value]).filter((v) => isScalar(v));
    });
  } catch (error) {
    if (error instanceof NotPlain) return [];
    throw error;
  }
}

/** The lines of a text that the one before it does not have, as places with their numbers. */
export function newLines(
  before: string | null,
  text: string,
): { start: number; end: number; line: number }[] {
  const there = new Set((before ?? '').split('\n'));
  let at = 0;
  return text.split('\n').flatMap((said, i) => {
    const start = at;
    at += said.length + 1;
    return there.has(said) || said.trim() === '' ? [] : [{ start, end: start + said.length, line: i + 1 }];
  });
}

// Only raw recognition is reusable during one synchronous reading. Owner exceptions still depend on the path.
const wordValues = remembered((text) => recognise(text));

/**
 * Reads a file of `home/` as the owner's words, or as a program. In a skill and an automation the lines that the owner
 * wrote are read like a message, and the rest as a program. `inForce`: the text that stood there before the owner's
 * hand; without it none of the lines is known to be the owner's.
 */
export const readingOf =
  (path: string, inForce?: string | null) =>
  (text: string): Found[] => {
    if (TRACKER.test(path)) return inTracker(text);
    if (CONNECTOR.test(path)) return inConnector(text);
    if (SYSTEM.test(path)) return inSystem(text);
    if (PINNED.test(path)) return inPinned(text);
    if (BOT.test(path)) return wordValues(withoutSignIns(text)).map((f) => ({ ...f }));
    if (WORDS.test(path)) return wordValues(text).map((f) => ({ ...f }));
    const found = recogniseProgram(text);
    if (inForce === undefined || !MIXED.test(path)) return found;
    const code = [...text.matchAll(FENCED)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
    const mine: { start: number; end: number }[] = [];
    for (const { start, end } of newLines(inForce, text)) {
      if (code.some((c) => c.start <= start && end <= c.end)) continue;
      const last = mine.at(-1);
      // Lines that follow each other are read together, as what they say belongs together.
      if (last?.end === start - 1) last.end = end;
      else mine.push({ start, end });
    }
    const said = mine.flatMap(({ start, end }) =>
      recognise(text.slice(start, end)).map((f) => ({ ...f, start: start + f.start, end: start + f.end })),
    );
    const more = found.filter((f) => !said.some((s) => s.start < f.end && f.start < s.end));
    return [...said, ...more].sort((a, b) => a.start - b.start);
  };

type Kept = Pick<Redactor, 'isKept'>;

/** The values of a file, without those that the owner has put back in it. `inForce`: see `readingOf`. */
export const valuesIn = (redactor: Kept, path: string, text: string, inForce?: string | null): Found[] =>
  readingOf(
    path,
    inForce,
  )(text).filter((f) => isSecretField(f.kind, f.field) && !redactor.isKept(text, f, path));

/** The text as a prompt may hold it: each value is named and not said. `inForce`: see `readingOf`. */
export function masked(redactor: Kept, path: string, text: string, inForce?: string | null): string {
  const found = valuesIn(redactor, path, text, inForce);
  if (found.length === 0) return text;
  return put(
    text,
    found.map(({ start, end, kind }) => ({ start, end, text: KINDS[kind].short })),
    [],
  ).text;
}

/** A text that was written after `masked`, with the lines of the file as they are where only the names stand. */
export function unmasked(redactor: Kept, path: string, inForce: string | null, text: string): string {
  if (inForce === null) return text;
  const shown = masked(redactor, path, inForce).split('\n');
  const real = inForce.split('\n');
  const back = new Map(shown.flatMap((line, i) => (line === real[i] ? [] : [[line, real[i] ?? line]])));
  return shown.length !== real.length || back.size === 0
    ? text
    : text
        .split('\n')
        .map((line) => back.get(line) ?? line)
        .join('\n');
}

/**
 * For whoever writes a file without the owner: a value is not theirs to keep, and nothing is written. Only the lines
 * that are new against the text in force count: what stands there already is not theirs either.
 */
export function requireNoValue(
  redactor: Kept,
  path: string,
  text: string,
  inForce: string | null = null,
): void {
  const found = valuesIn(redactor, path, text);
  if (found.length === 0) return;
  const wrong = newLines(inForce, text).find((l) => found.some((f) => f.start < l.end && l.start < f.end));
  if (wrong !== undefined)
    throw new XinuError(
      'invalid_argument',
      `Line ${wrong.line} of this text holds a password, a code or a number for the vault, so nothing was written: put the stand-in of its item there, as [vault: Wi-Fi], or ask the owner.`,
      { reason: 'secret', path, line: wrong.line },
    );
}

/** The same for what a proposal would put in force: files by their paths, and every other text by itself. */
export function requireNoValueIn(
  redactor: Kept,
  v: Json,
  target: string,
  inForce: (path: string) => string | null,
): void {
  if (typeof v === 'string') requireNoValue(redactor, target, v, inForce(target));
  else if (Array.isArray(v)) for (const x of v) requireNoValueIn(redactor, x, target, inForce);
  else if (typeof v === 'object' && v !== null) {
    const path = typeof v['path'] === 'string' ? v['path'] : target;
    for (const [name, x] of Object.entries(v))
      if (name !== 'path') requireNoValueIn(redactor, x, path, inForce);
  }
}

/** What a stand-in is in a file: it has no range there, so its words say which one it is. */
export const STAND_INS = /\[vault: [^\][\n]{0,400}\]/g;
export const standInsOf = (text: string): string[] => [...text.matchAll(STAND_INS)].map((m) => m[0]);

/** What stands before the value in a line of YAML: the dashes of a list, and the name, in quotes or not. */
const NAME = /^\s*(?:- +)*(?:(?:"[^"]*"|'[^']*'|[^\s"'|>#&*!?%@`{}[\],:][^:[\n]*):[ \t]+)?/;
/** A value that is not in quotes. */
const PLAIN_VALUE = /^([^\s"'|>#&*!%@`{].*?)[ \t]*$/;
/** The colon in a stand-in ends a name in YAML, so a value that holds one goes into quotes. */
export const quoted = (path: string, text: string): string =>
  !/\.ya?ml$/i.test(path)
    ? text
    : text
        .split('\n')
        .map((line) => {
          if (!line.includes('[vault: ')) return line;
          const name = NAME.exec(line)?.[0] ?? '';
          const m = PLAIN_VALUE.exec(line.slice(name.length));
          return m === null ? line : `${name}${JSON.stringify(m[1] ?? '')}`;
        })
        .join('\n');
