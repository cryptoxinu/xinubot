import type { FormFacts, FormField } from '../browser/types.ts';

const KB = 1024;
const SIZES: Readonly<Record<string, number>> = {
  ...{ b: 1, byte: 1, bytes: 1, k: KB, kb: KB, kib: KB, kilobytes: KB },
  ...{ m: KB ** 2, mb: KB ** 2, mib: KB ** 2, megabyte: KB ** 2, megabytes: KB ** 2 },
  ...{ g: KB ** 3, gb: KB ** 3, gib: KB ** 3, gigabyte: KB ** 3, gigabytes: KB ** 3 },
};
const SIZE = String.raw`(\d+(?:[.,]\d+)?)\s*(kilobytes|megabytes?|gigabytes?|[kmg]i?b)\b`;
/** "Up to 10 MB", "max. file size: 10 MB", "must not exceed 10 MB". */
const BEFORE = new RegExp(
  String.raw`(?:max(?:imum)?|up to|at most|no (?:larger|bigger|more) than|(?:less|smaller) than|under|below|limit|exceed|over|larger than|bigger than)\b[^\d\n]{0,40}${SIZE}`,
  'giu',
);
/** "10 MB max", "10 MB or less", "10 MB limit". */
const BEHIND = new RegExp(
  String.raw`${SIZE}\s*(?:\)|,)?\s*(?:max(?:imum)?|or (?:less|smaller)|limit|at most|per file)\b`,
  'giu',
);
/** On a whole page a size is that of a file only beside a word for one. */
const OF_FILES =
  /\b(?:files?|uploads?|uploaded|attachments?|attach|documents?|pdfs?|deck|résumé|resume|cv)\b/iu;

const bytesOf = (n: string, unit: string): number =>
  Math.floor(Number(n.replace(',', '.')) * (SIZES[unit.toLowerCase()] ?? NaN));

/** The size that these words allow. Of several the largest: which kind of file each is for, only a person can say. */
export function sizeSaid(text: string): number | undefined {
  const all = [...text.matchAll(BEFORE), ...text.matchAll(BEHIND)]
    .map(([, n = '', unit = '']) => bytesOf(n, unit))
    .filter((n) => Number.isFinite(n) && n > 0);
  return all.length === 0 ? undefined : Math.max(...all);
}

/** A bare number is bytes only where it can be nothing else: "10" may well be megabytes. */
const LEAST_BARE = 64 * KB;
/** What a page declares for its own script: "10MB", or a number of bytes. */
export function sizeDeclared(value: string): number | undefined {
  const [, n = '', unit = ''] = /^\s*(\d+(?:[.,]\d+)?)\s*([a-z]*)\s*$/iu.exec(value) ?? [];
  const bytes = unit === '' ? Number(n) : bytesOf(n, unit);
  return Number.isFinite(bytes) && bytes >= (unit === '' ? LEAST_BARE : 1) ? bytes : undefined;
}

/**
 * How large a file the site takes in this field, where it says so (K36): beside the field first, then for its form, then in
 * the words of a page that has no other place for a file. Undefined: it says nothing that code surely understands.
 */
export function limitOf(
  f: FormField,
  facts: Pick<FormFacts, 'fields' | 'along' | 'text'>,
): number | undefined {
  if (f.inputType !== 'file') return undefined;
  const own =
    (f.maxSize === undefined ? undefined : sizeDeclared(f.maxSize)) ??
    sizeSaid(`${f.label}\n${f.help ?? ''}`);
  if (own !== undefined) return own;
  // The field by which a form tells it to its own server.
  const ofForm = facts.along.find((a) => a.name.toUpperCase() === 'MAX_FILE_SIZE')?.text;
  const declared = ofForm === undefined ? undefined : sizeDeclared(ofForm);
  if (declared !== undefined) return declared;
  if (facts.fields.filter((x) => x.inputType === 'file').length !== 1) return undefined;
  return sizeSaid(
    facts.text
      .split('\n')
      .filter((l) => OF_FILES.test(l))
      .join('\n'),
  );
}

/** As a person says it: "12.4 MB". */
export function sizeInWords(bytes: number): string {
  const [n, unit] = bytes >= KB ** 2 ? [bytes / KB ** 2, 'MB'] : [bytes / KB, 'KB'];
  return `${Number(n.toFixed(2))} ${unit}`;
}
