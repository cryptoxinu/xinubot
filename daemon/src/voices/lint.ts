import { closingOf, openingOf } from './mirror.ts';
import { OF_ITSELF, RULES, isGiven } from './lint-rules.ts';
import { fullForms, shortForms } from './contractions.ts';
import { type Normal, normalise, wordsOf } from './normalise.ts';
import { type Sentence, sentencesOf } from './sentences.ts';
import type {
  Antislop,
  Exemplar,
  FeatureProfile,
  LintFailure,
  LintReport,
  Mirror,
  Sources,
  Task,
  Voice,
} from './types.ts';

/** Rises with any change of a rule. The version of the lists comes to it, so that both show in `drafts.lint_version`. */
const RULES_VERSION = 4;
export const lintVersion = (lists: Pick<Antislop, 'version'>): number => RULES_VERSION * 1000 + lists.version;

/** With fewer exemplars than this nothing says how long the owner writes. */
const THIN = 3;

export interface LintInput {
  text: string;
  /** A routine wrote its own brief. Its owner did not supply those sentences. */
  isRoutine?: boolean;
  /** Only of a task that writes one. */
  subject?: string;
  voice: Voice;
  /** The chosen ones, all in the language of the draft. */
  exemplars: readonly Exemplar[];
  sources: Sources;
  /** The owner's last messages to these people, in the language of the draft, and their habits. */
  ownLast: readonly string[];
  mirror: Mirror | null;
  language: string;
  opensThread: boolean;
  task: Task;
  /** The words that were asked for. */
  length: number;
  antislop: Antislop;
  /** Texts that the request held to show how the owner corrects. They are no source either. */
  earlier?: readonly string[];
  /** Names of the people whom the space knows, for a language in which each noun has a capital. */
  people?: readonly string[];
  /** What the owner took out of a draft lately, beside the lists. */
  taken?: readonly string[];
}
export interface Checked extends LintInput {
  normal: Normal;
  body: string;
  bodyFrom: number;
  sentences: Sentence[];
  features: FeatureProfile;
  thin: boolean;
  /** There is something of this language to measure against: a list, or exemplars. */
  hasMeasure: boolean;
}

export const hasList = (antislop: Antislop, language: string): boolean =>
  antislop.lists.some((l) => l.lang === language);

const EMOJI =
  /(?![\d#*©®™])\p{Extended_Pictographic}(?:\ufe0f|\u200d\p{Extended_Pictographic}|\p{Emoji_Modifier})*/gu;
export const emojiIn = (text: string): RegExpExecArray[] => [...text.matchAll(EMOJI)];
/** A dash between two clauses. Not that of a range between two numbers, of a joined word or at the head of a list item. */
export const dashesIn = (text: string): RegExpExecArray[] => [
  ...text.matchAll(
    /(?<!\d\s?)[\u2013\u2014]|[\u2013\u2014](?!\s?\d)|(?<=\S)[^\S\n]-{1,3}\s(?=\S)|(?<=\p{L})--(?=\p{L})/gu,
  ),
];

/** How a text is written, for the lint, for what an edit teaches and for the card. */
export function profileOf(text: string): FeatureProfile {
  const [opening, closing] = [openingOf(text), closingOf(text)];
  const { body } = bodyWithin(text);
  const sentences = sentencesOf(body);
  const lengths = sentences.map((s) => wordsOf(s.text).length);
  const normal = normalise(body).text;
  const starts = sentences.map((s) => /\p{L}/u.exec(s.text)?.[0] ?? '');
  const count = (re: RegExp): number => body.match(re)?.length ?? 0;
  return {
    ...{ words: wordsOf(text).length, sentences: sentences.length, longest: Math.max(0, ...lengths) },
    mean: lengths.length === 0 ? 0 : lengths.reduce((a, b) => a + b, 0) / lengths.length,
    ...{ contractions: shortForms(normal).length, fullForms: fullForms(normal).length },
    exclamations: text.match(/!/g)?.length ?? 0,
    ...{ semicolons: count(/;/g), dashes: dashesIn(body).length, ellipses: count(/…|\.{3,}/g) },
    ...{ emoji: emojiIn(text).length, opening: opening?.form ?? '', closing: closing?.form ?? '' },
    endStop: /[.!?…]["')\]]*$/u.test(body.trimEnd()),
    lower: starts.length > 0 && starts.filter((c) => /\p{Ll}/u.test(c)).length > starts.length / 2,
  };
}
/** What stands between the greeting and the end. */
export function bodyWithin(text: string): { body: string; from: number } {
  const from = openingOf(text)?.to ?? 0;
  const to = closingOf(text)?.from ?? text.length;
  return to <= from ? { body: text, from: 0 } : { body: text.slice(from, to), from };
}

/** Plain code and no model: what in a text is not how this person writes to these people, or was made up. */
export function lint(
  i: LintInput,
): Pick<LintReport, 'passed' | 'failures' | 'features' | 'thinVoice' | 'version' | 'mirror'> {
  const { body, from } = bodyWithin(i.text);
  const features = profileOf(i.text);
  const thin = i.exemplars.length < THIN;
  const checked: Checked = {
    ...{
      ...i,
      normal: normalise(i.text),
      body,
      bodyFrom: from,
      sentences: sentencesOf(body),
      features,
      thin,
    },
    hasMeasure: hasList(i.antislop, i.language) || i.exemplars.length > 0,
  };
  const failures = RULES.flatMap(([rule, fn]) =>
    fn(checked)
      // Only words explicitly kept verbatim excuse a routine's copy. LN-10 already leaves those out.
      .filter((f) => rule === OF_ITSELF || (rule === 'LN-10' && i.isRoutine === true) || !isGiven(checked, f))
      .map((f): LintFailure => ({ rule, ...f, found: f.found.trim().slice(0, 200) })),
  );
  return {
    ...{ passed: failures.length === 0, failures, features, thinVoice: thin },
    ...{ version: lintVersion(i.antislop), mirror: i.mirror },
  };
}
