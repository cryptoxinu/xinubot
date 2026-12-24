import type { Labels } from '@xinu/proto';
import { NONE } from '../tools/labels.ts';
import { unionLabels } from '../store/tx.ts';
import { changedSentences, removedRuns } from './diff.ts';
import { cutTo } from './exemplars.ts';
import { profileOf } from './lint.ts';
import { closingOf, openingOf, withNames } from './mirror.ts';
import { phraseIn, plain, wordsOf } from './normalise.ts';
import { sameHandle } from './relations.ts';
import { specificsOf } from './specifics.ts';
import type { Features, Mirror } from './types.ts';

/** One time that the owner changed a draft. */
export interface Correction {
  /** What the model wrote. */
  draft: string;
  /** What the owner made of it. Missing where the owner only said what was wrong. */
  final?: string;
  /** The owner's own words about it, when they told the bot to write it anew. */
  said?: string;
  handles: readonly string[];
  /** Strangers' text was in reach when the model wrote it. No other call sees a word of it, and nobody else feels it. */
  tainted: boolean;
  /** Of all that it was made of. */
  labels: Labels;
}

/** What the last corrections teach the next draft. Nobody is asked, and nothing of it is a rule for good (rule 16). */
export interface Lessons {
  features: (f: Features) => Features;
  /** For a reply, where the owner's last messages count and the card does not. */
  mirror: (m: Mirror | null) => Mirror | null;
  /** Words that the owner took out twice and has not used since. */
  taken: string[];
  /** Of the length that would be asked for. */
  length: number;
  /** For the model: each correction in the owner's words, where it was for these same people. */
  shown: string[];
  /** The texts behind `shown`, whose sentences, names and figures belong to those messages alone. */
  texts: string[];
  /** Of what is in `shown`. */
  labels: Labels;
  /** Whose messages it was learned from. Null: there is nothing. */
  teaches: 'these' | 'others' | null;
}

const MOST_SHOWN = 3;
const MOST_WORDS = 60;
const MOST_TAKEN = 12;
/** One edit can be about a fact. Two that agree are about the words. */
const AGREED = 2;
/** So much one edit may ask for, less or more. */
const [LEAST_LENGTH, MOST_LENGTH] = [0.8, 1.25];
const SMALL = new Set(
  'the a an and or but to of in on at for with from by as is are was were be been it this that these those i you we they he she my your our their me us them so if then than not no do does did have has had will would can could should about into over just very really also more some any all there here what when where who how'.split(
    ' ',
  ),
);
const DAYS =
  /^(?:today|tomorrow|tonight|yesterday|morning|afternoon|evening|night|noon|week|month|year|now|soon|later)$/;

/** Habits that one edit shows, as changes of a card. */
export function habitsOf({ draft, final }: Pick<Correction, 'draft' | 'final'>): Partial<Features> {
  if (final === undefined) return {};
  const [a, b] = [profileOf(draft), profileOf(final)];
  const list = (t: string): boolean => /^\s*(?:[-*•]|\d+[.)])\s+\S/mu.test(t);
  const gone = (was: number, is: number): boolean | null =>
    was > 0 && is === 0 ? false : was === 0 && is > 0 ? true : null;
  const pick = <K extends keyof Features>(key: K, value: Features[K] | null): Partial<Features> =>
    value === null ? {} : { [key]: value };
  const [opened, closed] = [openingOf(final), closingOf(final)];
  return {
    ...(a.exclamations === b.exclamations ? {} : { exclamations: b.exclamations }),
    ...pick('semicolons', gone(a.semicolons, b.semicolons)),
    ...pick('dashes', gone(a.dashes, b.dashes)),
    ...pick('ellipses', gone(a.ellipses, b.ellipses)),
    ...pick('lists', gone(list(draft) ? 1 : 0, list(final) ? 1 : 0)),
    ...(a.emoji === b.emoji ? {} : { emoji: b.emoji === 0 ? 'none' : b.emoji === 1 ? 'rare' : 'ok' }),
    ...(b.contractions > a.contractions && b.fullForms < a.fullForms
      ? { contractions: 'always' as const }
      : {}),
    ...(b.contractions < a.contractions && b.fullForms > a.fullForms
      ? { contractions: b.contractions === 0 ? ('never' as const) : ('mixed' as const) }
      : {}),
    ...(a.lower === b.lower ? {} : { capitals: b.lower ? ('lower' as const) : ('standard' as const) }),
    ...(b.sentences === 1 && a.endStop !== b.endStop
      ? { endStop: b.endStop ? ('always' as const) : ('never' as const) }
      : {}),
    ...(a.opening === b.opening ? {} : { greeting: opened === null ? [] : [withNames(opened, '{first}')] }),
    ...(a.closing === b.closing ? {} : { signOff: closed === null ? [] : [withNames(closed, '{owner}')] }),
  };
}

/** Words that the owner struck out and that say nothing of their own: no name, no figure, no day. */
export function takenOut({ draft, final }: Pick<Correction, 'draft' | 'final'>): string[] {
  if (final === undefined) return [];
  const kept = plain(final);
  return removedRuns(draft, final).flatMap((run) => {
    const phrase = run.join(' ');
    const words = run.map(plain);
    const isPlain =
      run.length <= 5 &&
      words.some((w) => w.length >= 4 && !SMALL.has(w)) &&
      !words.some((w) => DAYS.test(w)) &&
      specificsOf(phrase).length === 0 &&
      // A capital inside it is a name. One at the beginning may be that of the sentence.
      !run.slice(1).some((w) => /^\p{Lu}/u.test(w) && !/^I(?:'|$)/.test(w)) &&
      !(run.length === 1 && /^\p{Lu}/u.test(phrase));
    return isPlain && !kept.includes(plain(phrase)) ? [plain(phrase)] : [];
  });
}

const quoted = (s: readonly string[]): string => `"${cutTo(s.join(' ').replaceAll('"', "'"), MOST_WORDS)}"`;
function shownOf(c: Correction): string[] {
  const said = c.said === undefined ? [] : [`Of a draft the owner said: ${quoted([c.said])}`];
  return [...said, ...changeIn(c)];
}
function changeIn(c: Correction): string[] {
  if (c.final === undefined) return [];
  const { was, is } = changedSentences(c.draft, c.final);
  if (is.length === 0 && was.length === 0) return [];
  const now = is.length === 0 ? 'The owner took it out.' : `The owner made it: ${quoted(is)}`;
  return [`${was.length === 0 ? 'A draft lacked something.' : `A draft said: ${quoted(was)}`} ${now}`];
}

const holds = (text: string | undefined, phrase: string): boolean =>
  text !== undefined && plain(text).search(phraseIn(phrase)) >= 0;
/** The phrases that so many edits took out, counted from the newest until one in which the owner has the phrase. */
function takenFor(corrections: readonly Correction[]): string[] {
  const out = corrections.map(takenOut);
  return [...new Set(out.flat())].filter((phrase) => {
    const back = corrections.findIndex((c) => holds(c.final, phrase));
    const since = back < 0 ? out : out.slice(0, back);
    return since.filter((phrases) => phrases.some((p) => holds(p, phrase))).length >= AGREED;
  });
}
/** A newer edit put back what this one took out, or took out what this one put in. */
function isUndone(c: Correction, newer: readonly Correction[]): boolean {
  if (c.final === undefined) return false;
  const added = takenOut({ draft: c.final, final: c.draft });
  return (
    takenOut(c).some((p) => newer.some((n) => holds(n.final, p))) ||
    newer.some((n) => takenOut(n).some((out) => added.some((p) => holds(out, p))))
  );
}
const lengthOf = (c: Correction): number =>
  Math.min(
    MOST_LENGTH,
    Math.max(LEAST_LENGTH, wordsOf(c.final ?? '').length / Math.max(1, wordsOf(c.draft).length)),
  );

/**
 * From the owner's last corrections in one voice, the newest first. Where two of them disagree the newer one counts, and
 * one for the same people before one for others. What somebody was told goes to nobody else: from a message to others
 * only the habits are learned, and from one that a stranger had a part in nothing at all.
 */
export function lessonsFrom(corrections: readonly Correction[], handles: readonly string[]): Lessons {
  // Everybody who gets this one got that one too.
  const isTheirs = (c: Correction): boolean =>
    handles.length > 0 && handles.every((h) => c.handles.some((x) => sameHandle(x, h)));
  const usable = corrections.filter((c) => isTheirs(c) || !c.tainted);
  const theirs = usable.filter(isTheirs);
  const ordered = [...theirs, ...usable.filter((c) => !isTheirs(c))];
  const habits = ordered
    .map(habitsOf)
    .reverse()
    .reduce<Partial<Features>>((all, h) => ({ ...all, ...h }), {});
  const edited = ordered.filter((c) => c.final !== undefined);
  const newest = edited[0]?.final;
  const words = newest === undefined ? null : profileOf(newest);
  const [mine, all] = [theirs.filter((c) => c.final !== undefined), edited].map((c) => c.map(lengthOf));
  const lengths = [mine ?? [], all ?? []].find((l) => l.length >= AGREED) ?? [];
  const shown = theirs
    .filter((c) => !c.tainted && !isUndone(c, theirs.slice(0, theirs.indexOf(c))))
    .map((c) => ({ c, lines: shownOf(c) }))
    .filter(({ lines }) => lines.length > 0)
    .slice(0, MOST_SHOWN);
  return {
    features(f) {
      const next = { ...f, ...habits };
      if (words === null || words.sentences === 0) return next;
      // What the owner wrote themself is inside of what they want.
      const [least, most] = f.sentenceWords;
      return {
        ...next,
        sentenceWords: [
          Math.min(least, Math.max(1, Math.floor(words.mean))),
          Math.max(most, Math.ceil(words.mean)),
        ],
      };
    },
    mirror(m) {
      const mine = theirs.map(habitsOf);
      const opens = mine.find((h) => h.greeting !== undefined)?.greeting;
      const closes = mine.find((h) => h.signOff !== undefined)?.signOff;
      if (opens === undefined && closes === undefined) return m;
      const forms = (given: readonly string[], of: typeof openingOf): string[] =>
        given.length === 0
          ? ['']
          : given.map((g) => of(`${g}\n\nA.`)?.form ?? of(`A.\n\nB.\n\n${g}`)?.form ?? '');
      return {
        words: m?.words ?? [],
        opens: opens === undefined ? (m?.opens ?? ['']) : forms(opens, openingOf),
        closes: closes === undefined ? (m?.closes ?? ['']) : forms(closes, closingOf),
      };
    },
    taken: takenFor(usable).slice(0, MOST_TAKEN),
    length: lengths.length === 0 ? 1 : lengths.reduce((a, b) => a + b, 0) / lengths.length,
    shown: shown.flatMap((s) => s.lines),
    texts: shown.flatMap(({ c }) => [c.said, c.final, c.draft]).filter((s) => s !== undefined),
    labels: shown.map(({ c }) => c.labels).reduce(unionLabels, NONE),
    teaches: theirs.length > 0 ? 'these' : edited.length > 0 ? 'others' : null,
  };
}
