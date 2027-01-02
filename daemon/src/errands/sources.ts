import { runInNewContext } from 'node:vm';
import type { ErrandFieldKind, ErrandSource } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import type { AnswerQuestion, Answers, KnownAnswer } from '../trackers/answers.ts';
import { digestOfWords } from './app-key.ts';
import { isEmptyValue } from './canonical.ts';
import { sizeInWords } from './file-limit.ts';
import { LONGEST_SHOWN, MOST_FILE_BYTES } from './map.ts';
import type { KeptField, PlanLine } from './types.ts';

export interface SourceParts {
  r: Reader;
  space: string;
  answers: Answers;
  /** The key of the digests, asked for only where one is made. */
  key: () => string;
  /** `field digest`: files that the owner wants there although the site may not take them. */
  insists?: readonly string[];
  /** Of a file that a bot names: whether it is not to know that there is one. To it the file is then not here (R-736). */
  isHidden?: (sha256: string) => boolean;
}
/** What a source comes to at this moment. `why`: it does not go into this field, in words for the owner. */
export type Value =
  | {
      /** What is put there: the text, the value of a choice, `true` or `false`, the digest of a file. */
      value: string;
      shown: string;
      source: ErrandSource;
      /** It goes there only when the owner has seen it on a sheet that they signed (rule 9). */
      held: boolean;
    }
  /** `isLimit`: only the site's own word on the size of a file stands against it, and the owner can still want it there. */
  | { why: string; isLimit?: true };

/** What the sheet, the rows and every release say of a new password. What it is stands in the vault alone. */
export const NEW_PASSWORD = 'A new password, kept in your vault';
/** A question as the answers know it. */
export const questionOf = (f: Pick<KeptField, 'label' | 'kind' | 'options'>): AnswerQuestion => ({
  ...{ label: f.label, kind: f.kind },
  ...(f.options === undefined ? {} : { options: f.options.map((o) => o.text) }),
});
export const digestOfValue = (kind: ErrandFieldKind, value: string): string =>
  kind === 'file' ? value : sha256Hex(value);

/** A pattern of a page can take for ever, so it gets a moment. Null: nobody can say. */
export function matches(pattern: string, value: string): boolean | null {
  try {
    const is: unknown = runInNewContext(
      `new RegExp('^(?:' + p + ')$', 'v').test(v)`,
      { p: pattern, v: value },
      { timeout: 50 },
    );
    return typeof is === 'boolean' ? is : null;
  } catch {
    return null;
  }
}
function isDay(value: string): boolean {
  const at = /^\d{4}-\d\d-\d\d$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN;
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(value);
}
const FORMS: Partial<Record<ErrandFieldKind, [(v: string) => boolean, string]>> = {
  email: [(v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'this is no mail address'],
  url: [(v) => URL.parse(v) !== null, 'this is no address of a page'],
  number: [(v) => v.trim() !== '' && Number.isFinite(Number(v)), 'this is no number'],
  date: [isDay, 'this is no date: write it as 2027-12-31'],
  phone: [(v) => (v.match(/\d/g)?.length ?? 0) >= 6, 'this is no phone number'],
  check: [(v) => v === 'true' || v === 'false', 'a box is ticked or not'],
};
/** Whether the field takes it, before anything is typed (rule 12). Null: it does. */
export function misfit(f: Omit<KeptField, 'value'>, value: string): string | null {
  if (f.kind === 'password' || f.kind === 'code') return 'only you can put this in';
  if (isEmptyValue(f.kind, value))
    return !f.required
      ? null
      : f.kind === 'check'
        ? 'the page goes on only when this is ticked'
        : 'the page wants something here';
  if (f.options !== undefined && !f.options.some((o) => o.value === value))
    return 'the page does not offer this';
  if (value.length > LONGEST_SHOWN) return 'it is too long to be shown whole on a sheet';
  if (f.kind === 'text' && /[\r\n]/.test(value)) return 'the page takes one line here';
  if (f.maxChars !== undefined && value.length > f.maxChars)
    return `it is ${value.length} characters long and the page takes ${f.maxChars}`;
  const form = FORMS[f.kind];
  if (form !== undefined && !form[0](value)) return form[1];
  if (f.pattern !== undefined && matches(f.pattern, value) === false)
    return f.help === undefined
      ? 'the page wants it in another form'
      : `the page wants it in another form: ${f.help.slice(0, 200)}`;
  return null;
}

/** Whether the field takes a file of this kind, by the words that the page itself has for it. */
function takesFile(accept: readonly string[], name: string, mediaType: string): boolean {
  const all = accept.map((a) => a.toLowerCase()).filter((a) => a !== '');
  return (
    all.length === 0 ||
    all.some((a) =>
      a.startsWith('.')
        ? name.toLowerCase().endsWith(a)
        : a.endsWith('/*')
          ? mediaType.startsWith(a.slice(0, -1))
          : a === mediaType,
    )
  );
}
/** A stored file of this space, by its digest. */
export function fileIn(
  r: Reader,
  space: string,
  sha256: string,
): { bytes: number; mediaType: string } | null {
  const row = r.prepare('SELECT size, media_type, labels FROM blobs WHERE sha256 = ?').get([sha256]);
  if (row === undefined) return null;
  const { spaces = [] } = JSON.parse(String(row['labels'])) as { spaces?: string[] };
  return spaces.some((s) => s !== space)
    ? null
    : { bytes: Number(row['size']), mediaType: String(row['media_type']) };
}
/** How a plan notes that the owner wants this very file in this very field, over the limit that they have read there. */
export const insisted = (field: string, sha256: string, maxBytes: number): string =>
  `${field} ${sha256} ${maxBytes}`;
const NOT_HERE: Value = { why: 'this file is not here any more' };
function fileFor(p: SourceParts, f: KeptField, { name, sha256 }: { name: string; sha256: string }): Value {
  const file = fileIn(p.r, p.space, sha256);
  if (file === null) return NOT_HERE;
  if (f.kind !== 'file') return { why: 'the page wants no file here' };
  if (file.bytes > MOST_FILE_BYTES) return { why: 'this file is over 50 MB' };
  if (
    f.maxBytes !== undefined &&
    file.bytes > f.maxBytes &&
    p.insists?.includes(insisted(f.id, sha256, f.maxBytes)) !== true
  )
    return {
      why: `this file is ${sizeInWords(file.bytes)} and the page takes at most ${sizeInWords(f.maxBytes)}: give a smaller one, or the same once more to send it all the same`,
      isLimit: true,
    };
  if (!takesFile(f.accept ?? [], name, file.mediaType))
    return { why: `the page takes ${(f.accept ?? []).join(', ').slice(0, 200)}` };
  return {
    ...{ value: sha256, shown: name, held: true },
    source: { kind: 'file', name, sha256, bytes: file.bytes },
  };
}

const plain = (s: string): string => s.normalize('NFC').trim().toLowerCase().replace(/\s+/gu, ' ');
/** The choice that an answer names, by its value or by its words. Two that fit are none. */
function choiceOf(f: KeptField, text: string): string | null {
  const fits = (f.options ?? []).filter((o) => o.value === text || plain(o.text) === plain(text));
  return new Set(fits.map((o) => o.value)).size === 1 ? (fits[0]?.value ?? null) : null;
}
export const shownOf = (f: Pick<KeptField, 'kind' | 'options'>, value: string): string => {
  if (f.kind === 'check') return value === 'true' ? 'Yes' : 'No';
  return f.options?.find((o) => o.value === value)?.text ?? value;
};

export const answerWith = (p: SourceParts, record: string): KnownAnswer | null =>
  p.answers.approved(p.r, p.space).find((a) => a.ref.recordId === record) ?? null;

/** An approved answer at the revision that was named, or the approved figure of this moment (rules 7 and 8). */
function fromAnswer(
  p: SourceParts,
  f: KeptField,
  s: Extract<ErrandSource, { kind: 'answer' | 'figure' }>,
): Value {
  const about = answerWith(p, s.record);
  if (about === null) return { why: 'you have not approved this answer' };
  const now = p.answers.value(p.r, p.space, { recordId: s.record, rev: s.rev });
  if ('gone' in now)
    return {
      why:
        now.gone === 'no_approved_figure'
          ? 'there is no approved figure for this'
          : 'this answer has changed',
    };
  const isFigure = about.kind === 'figure';
  if (isFigure !== (s.kind === 'figure')) return { why: 'this answer is of another kind' };
  if (s.kind === 'figure' && (s.metric !== about.metric || s.unit !== now.unit || s.period !== now.period))
    return { why: 'the figure is of another unit or period' };
  if (about.kind === 'file') {
    if (!/^[0-9a-f]{64}$/.test(now.text)) return { why: 'give the file itself' };
    return fileFor(p, f, { name: about.topic, sha256: now.text });
  }
  const value = f.options === undefined ? now.text : choiceOf(f, now.text);
  if (value === null) return { why: 'the page does not offer this' };
  return { value, shown: shownOf(f, value), source: s, held: about.sensitive || now.old };
}

/** What stands in the field when this line is typed now, and whether the field takes it. */
export function valueOf(p: SourceParts, f: KeptField, line: PlanLine): Value {
  if (f.refused !== undefined) return { why: f.refused };
  const got = fromSource(p, f, line);
  if ('why' in got || ['file', 'blank', 'new_password'].includes(got.source.kind)) return got;
  const why = misfit(f, got.value);
  return why === null ? got : { why };
}
function fromSource(p: SourceParts, f: KeptField, line: PlanLine): Value {
  const { source: s, text = '' } = line;
  if ('field' in s && s.field !== f.id) return { why: 'this was said of another field' };
  if (f.isNew === true && s.kind !== 'new_password')
    return { why: 'a new password is made for this, and your vault keeps it' };
  switch (s.kind) {
    case 'answer':
    case 'figure':
      return fromAnswer(p, f, s);
    case 'file':
      // Before anything is said of its size or its kind.
      return p.isHidden?.(s.sha256) === true ? NOT_HERE : fileFor(p, f, s);
    case 'owner':
    case 'draft': {
      if (digestOfWords(p.key(), text) !== s.digest)
        return { why: 'these are not the words that were given' };
      const held = s.kind === 'draft' || f.consent !== undefined;
      return { value: text, shown: shownOf(f, text), source: s, held };
    }
    case 'terms':
      return f.consent === 'terms'
        ? { value: 'true', shown: shownOf(f, 'true'), source: s, held: true }
        : { why: 'the page does not ask for this' };
    case 'option':
      return f.options === undefined
        ? { why: 'the page has no choices here' }
        : { value: s.value, shown: shownOf(f, s.value), source: s, held: false };
    case 'default':
      return digestOfWords(p.key(), f.value) === s.digest
        ? { value: f.value, shown: shownOf(f, f.value), source: s, held: false }
        : { why: 'the page has set something else since' };
    case 'blank':
      if (f.required) return { why: 'the page wants something here' };
      return { value: f.kind === 'check' ? 'false' : '', shown: '', source: s, held: false };
    case 'new_password':
      return f.isNew === true
        ? { value: NEW_PASSWORD, shown: NEW_PASSWORD, source: s, held: true }
        : { why: 'the page does not ask for this' };
    case 'known':
      return { why: 'this page is there to be read' };
  }
}
/** A line with words that a bot wrote for the owner to sign. */
export const draftLine = (key: string, field: string, text: string): PlanLine => ({
  ...{ field, text, source: { kind: 'draft', field, digest: digestOfWords(key, text) } },
});
/** A line whose words are the owner's own. */
export const ownLine = (key: string, field: string, text: string): PlanLine => ({
  ...{ field, text, source: { kind: 'owner', field, digest: digestOfWords(key, text) } },
});
