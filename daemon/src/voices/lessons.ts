import { changedSentences, removedRuns } from './diff.ts';
import { cutTo } from './exemplars.ts';
import { profileOf } from './lint.ts';
import { closingOf, openingOf, withNames } from './mirror.ts';
import { plain, wordsOf } from './normalise.ts';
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
  /** Strangers' text was in reach when the model wrote it, so its words are shown to no other call. */
  tainted: boolean;
}

/** What the last corrections teach the next draft. Nobody is asked, and nothing of it is a rule for good (rule 16). */
export interface Lessons {
  features: (f: Features) => Features;
  /** For a reply, where the owner's last messages count and the card does not. */
  mirror: (m: Mirror | null) => Mirror | null;
  /** Words that the owner took out. */
  taken: string[];
  /** Of the length that would be asked for. */
  length: number;
  /** For the model: each correction in the owner's words. */
  shown: string[];
  /** The texts behind `shown`, whose names and figures belong to those messages alone. */
  texts: string[];
  /** One of them was a message to these same people. */
  samePeople: boolean;
}

const MOST_SHOWN = 3;
const MOST_WORDS = 60;
const MOST_TAKEN = 12;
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
  if (c.tainted) return is.length === 0 ? [] : [now];
  return [`${was.length === 0 ? 'A draft lacked something.' : `A draft said: ${quoted(was)}`} ${now}`];
}

/**
 * From the owner's last corrections in one voice, the newest first. Where two of them disagree the newer one counts, and
 * one for the same people before one for others.
 */
export function lessonsFrom(corrections: readonly Correction[], handles: readonly string[]): Lessons {
  const isTheirs = (c: Correction): boolean => c.handles.some((h) => handles.includes(h));
  const ordered = [...corrections.filter(isTheirs), ...corrections.filter((c) => !isTheirs(c))];
  const habits = ordered
    .map(habitsOf)
    .reverse()
    .reduce<Partial<Features>>((all, h) => ({ ...all, ...h }), {});
  const [newest] = ordered.filter((c) => c.final !== undefined);
  const words = newest?.final === undefined ? null : profileOf(newest.final);
  const ratio =
    newest === undefined || words === null ? 1 : words.words / Math.max(1, wordsOf(newest.draft).length);
  const shown = ordered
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
      const mine = ordered.filter(isTheirs).map(habitsOf);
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
    taken: [...new Set(ordered.flatMap(takenOut))].slice(0, MOST_TAKEN),
    length: ratio > 0.8 && ratio < 1.25 ? 1 : Math.min(1.6, Math.max(0.4, ratio)),
    shown: shown.flatMap((s) => s.lines),
    texts: shown
      .flatMap(({ c }) => [c.said, c.final, c.tainted ? undefined : c.draft])
      .filter((s) => s !== undefined),
    samePeople: ordered.some(isTheirs),
  };
}
