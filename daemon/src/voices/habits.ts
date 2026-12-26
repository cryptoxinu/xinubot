import { closingOf, openingOf, withNames } from './mirror.ts';
import { profileOf } from './lint.ts';
import { wordsOf } from './normalise.ts';
import { sentencesOf } from './sentences.ts';
import { shapeOf } from './tasks.ts';
import type { Exemplar, FeatureProfile, Features } from './types.ts';

/** The habits of a card as plain sentences, for the model. They name what to do and list no phrase to avoid. */
export function habitWords(f: Features): string {
  const [least, most] = f.sentenceWords;
  return [
    `Sentences of ${least} to ${most} words.`,
    { always: 'Always use contractions.', mixed: '', never: 'No contractions: write the full forms.' }[
      f.contractions
    ],
    f.exclamations === 0
      ? 'No exclamation marks.'
      : `At most ${f.exclamations} exclamation mark${f.exclamations === 1 ? '' : 's'}.`,
    f.semicolons ? '' : 'No semicolons.',
    f.dashes ? '' : 'No dashes between clauses.',
    f.ellipses ? '' : 'No trailing dots.',
    f.lists ? '' : 'No lists.',
    { none: 'No emoji.', rare: 'At most one emoji, and seldom.', ok: 'Emoji are fine.' }[f.emoji],
    {
      always: 'A message of one line ends with a full stop.',
      mixed: '',
      never: 'A message of one line has no full stop at its end.',
    }[f.endStop],
    f.capitals === 'lower' ? 'Sentences begin with a small letter.' : '',
  ]
    .filter((s) => s !== '')
    .join(' ');
}

/** The part of a sorted list that leaves out a tenth at each end. */
const span = (sorted: readonly number[]): [number, number] => {
  const at = (share: number): number =>
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;
  return [at(0.1), at(0.9)];
};
/** What so many of these do counts as a habit. */
const MOSTLY = 0.8;
const share = (of: readonly FeatureProfile[], is: (p: FeatureProfile) => boolean): number =>
  of.length === 0 ? 0 : of.filter(is).length / of.length;
/** The form that at least half of them have. */
function usual(forms: readonly string[]): string | null {
  const counts = new Map<string, number>();
  for (const f of forms) counts.set(f, (counts.get(f) ?? 0) + 1);
  const [best] = [...counts].sort((a, b) => b[1] - a[1]);
  return best !== undefined && best[1] * 2 >= forms.length ? best[0] : null;
}

/** The card as the owner's own texts show it (rule 23). What they do not show stays as it was. */
export function measured(card: Features, exemplars: readonly Exemplar[]): Features {
  const all = exemplars.map((e) => profileOf(e.text));
  const lengths = exemplars
    .flatMap((e) => sentencesOf(e.text).map((s) => wordsOf(s.text).length))
    .filter((n) => n > 0)
    .sort((a, b) => a - b);
  const [least, most] = span(lengths);
  const english = exemplars.some((e) => e.language === 'en');
  const [short, full] = [
    all.reduce((n, p) => n + p.contractions, 0),
    all.reduce((n, p) => n + p.fullForms, 0),
  ];
  const lines = all.filter((p) => p.sentences === 1);
  const marks = all.map((p) => p.exclamations).sort((a, b) => a - b);
  const openers = exemplars.filter((e) => {
    const shape = shapeOf(e.channel);
    return shape.opens && e.task === shape.first;
  });
  const [greets, ends] = [
    usual(openers.map((e) => withNames(openingOf(e.text), '{first}'))),
    usual(openers.map((e) => withNames(closingOf(e.text), '{owner}'))),
  ];
  const seen = share(all, (p) => p.emoji > 0);
  return {
    ...card,
    sentenceWords: least < most ? [Math.max(1, least), most] : card.sentenceWords,
    contractions:
      !english || short + full < 3
        ? card.contractions
        : short >= MOSTLY * (short + full)
          ? 'always'
          : short === 0
            ? 'never'
            : 'mixed',
    exclamations: marks[Math.floor(marks.length * 0.8)] ?? card.exclamations,
    semicolons: card.semicolons || share(all, (p) => p.semicolons > 0) >= 0.2,
    dashes: card.dashes || share(all, (p) => p.dashes > 0) >= 0.2,
    ellipses: card.ellipses || share(all, (p) => p.ellipses > 0) >= 0.2,
    emoji: seen === 0 ? 'none' : all.some((p) => p.emoji > 1) && seen > 0.5 ? 'ok' : 'rare',
    endStop:
      lines.length < 3
        ? card.endStop
        : share(lines, (p) => p.endStop) >= MOSTLY
          ? 'always'
          : share(lines, (p) => !p.endStop) >= MOSTLY
            ? 'never'
            : 'mixed',
    capitals: share(all, (p) => p.lower) >= MOSTLY ? 'lower' : 'standard',
    greeting: openers.length < 3 || greets === null ? card.greeting : greets === '' ? [] : [greets],
    signOff: openers.length < 3 || ends === null ? card.signOff : ends === '' ? [] : [ends],
  };
}

const KEYS: Readonly<Record<keyof Features, string>> = {
  ...{ sentenceWords: 'sentence_words', contractions: 'contractions', greeting: 'greeting' },
  ...{ signOff: 'sign_off', exclamations: 'exclamations', semicolons: 'semicolons', dashes: 'dashes' },
  ...{ ellipses: 'ellipses', lists: 'lists', emoji: 'emoji', endStop: 'end_stop', capitals: 'capitals' },
};
/** As a card writes them. */
export const inCard = (f: Features): Record<string, unknown> =>
  Object.fromEntries(
    (Object.keys(KEYS) as (keyof Features)[]).map((k) => [
      KEYS[k],
      typeof f[k] === 'boolean' ? (f[k] ? 'yes' : 'no') : f[k],
    ]),
  );
/** Each habit that differs, as a line for the owner. */
export function changesOf(before: Features, after: Features): { key: string; line: string }[] {
  const [a, b] = [inCard(before), inCard(after)];
  const said = (v: unknown): string =>
    Array.isArray(v)
      ? v.length === 0
        ? 'none'
        : typeof v[0] === 'number'
          ? v.join(' to ')
          : v.map((x) => `"${String(x).replaceAll('\n', ' / ')}"`).join(', ')
      : String(v);
  return Object.keys(a).flatMap((key) =>
    JSON.stringify(a[key]) === JSON.stringify(b[key])
      ? []
      : [{ key, line: `${key.replaceAll('_', ' ')}: ${said(a[key])} becomes ${said(b[key])}` }],
  );
}
