import { fullForm, shortForm } from './contractions.ts';
import { CAPITAL, NO_CLOSING, NO_GREETING } from './lint-rules.ts';
import { type LintInput, bodyWithin, dashesIn, emojiIn, lint } from './lint.ts';
import { closingOf, openingOf } from './mirror.ts';
import { plain, wordsOf } from './normalise.ts';
import { tidy } from './repair.ts';
import { type Sentence, sentencesOf } from './sentences.ts';
import { isTelling, specificsOf } from './specifics.ts';
import type { LintFailure } from './types.ts';

/** What stands in the text from here to there becomes this. */
interface Edit {
  from: number;
  to: number;
  with: string;
}
interface Now {
  input: LintInput;
  text: string;
  body: string;
  bodyFrom: number;
  /** Of the body, each with its place in the text. */
  sentences: Sentence[];
  failures: readonly LintFailure[];
}
/** The ways to put one kind of fault right, the best first. */
type Step = (n: Now) => Edit[][];

/** Phrases that say nothing by themselves. "Happy to help" can be the answer itself, so it is none of them. */
const EMPTY =
  /^(?:i )?hope (?:this|that|you|all)|reach(?:ing)? out|writing to|(?:checking in|circling back)|^i trust this|^let me know|^feel free|hesitate|forward to hearing|if you need$|great question|a moment$|^thank(?:s| you) for your (?:e?mail|message)|^please note|^needless to say|^as you (?:may|can)|worth noting|important to note|honest|end of the day|makes sense|^i just wanted to|^(?:furthermore|moreover|additionally|moving forward)/;
/** A clause that can stand alone. */
const CLAUSE =
  /^(?:i|you|we|they|he|she|it|there|that)(?:['’](?:m|re|s|ll|ve|d)|\s+(?:am|are|is|was|were|will|would|can|can['’]t|could|should|have|has|had|do|don['’]t|did|didn['’]t|won['’]t))(?!\p{L})/iu;
/** Between such a phrase and what the sentence is about. */
const LEAD =
  /^\s*,\s*(?:(?:and|but|so)\s+)?|^\s+(?:to\s+)?(?:(?:let you know|tell you|say|inform you|mention|note|share)\s+)?that\s+|^\s+(?:to\s+)?(?:let you know|tell you|say)\s+(?=(?:i|you|we|they|he|she|it|there)(?:['’]|\s)|(?:thanks|thank you|sorry)(?!\p{L}))|^\s+(?:to you\s+)?because\s+(?=(?:i|you|we|they|he|she|it|there|our|my)(?:['’]|\s))/iu;
/** What such a phrase says when it asks. */
const WONDERS = /^i was wondering if/;
const ABLE = /^\s*(?:perhaps\s+)?(you|we|i)\s+(could|can|would)\s+/i;
/** The rest of an offer that everybody makes at the end. */
const OFFER =
  /\b(?:reach out|get in touch|contact me|write to me|let me know)\b|\bif (?:you (?:have|need)|there(?:'s| is| are)) any.*$/g;
/** Words of the lists that have a plain one of the same form. */
const PLAIN: Readonly<Record<string, string>> = {
  ...{ utilize: 'use', utilizing: 'using', leverage: 'use', leveraging: 'using', facilitate: 'help with' },
  ...{
    crucial: 'important',
    pivotal: 'important',
    robust: 'solid',
    seamlessly: 'smoothly',
    seamless: 'smooth',
  },
  ...{ 'with regard to': 'about', 'in regards to': 'about', regarding: 'about', 'touch base': 'talk' },
  ...{ 'follow up on': 'come back to', 'i would like to': "I'd like to", 'please advise': 'please tell me' },
};
/** From this share on a sentence is such a phrase and not much else. */
const MOSTLY = 0.4;
const LONG = 4;
const COMMON = new Set(
  'that this with have will from your them then they there here been just know about what when would could should some very also more than into over only'.split(
    ' ',
  ),
);

const large = (s: string): string => s.replace(/^\p{Ll}/u, (c) => c.toUpperCase());
const starts = (n: Now, s: string): string => (n.input.voice.features.capitals === 'standard' ? large(s) : s);
const cut = (from: number, to: number): Edit => ({ from, to, with: '' });
/** Takes this away and begins what follows as a sentence begins. */
const cutTo = (n: Now, from: number, to: number): Edit => {
  const next = [...n.text.slice(to)][0] ?? '';
  return { from, to: to + next.length, with: starts(n, next) };
};
/** What is left would hang in the air: "Or if the key does not fit." */
const isRest = (text: string): boolean =>
  /^\s*(?:or|nor|and|than|which|who|whose|as well as|until|till|so that)(?!\p{L})/iu.test(text) ||
  // "If you can come, bring the key" stands by itself, and "if you can come" does not.
  (/^\s*(?:if|whether|when|because|unless|once|while|though|although)(?!\p{L})/iu.test(text) &&
    !/,\s*\p{L}/u.test(text) &&
    !/\?\s*$/.test(text));
const hasNoMore = (text: string): boolean => /^\s*[.!?]*\s*$/.test(text);

/** The words that say what the message is about. */
const toldIn = (texts: readonly string[]): Set<string> =>
  new Set(texts.flatMap((t) => wordsOf(plain(t))).filter((w) => w.length >= LONG && !COMMON.has(w)));

/** The phrases are most of this sentence, and nothing in it is what the message is about. */
function sharesNothing(n: Now, s: Sentence, asked: ReadonlySet<string>): boolean {
  const end = s.from + s.text.length;
  const text = plain(s.text);
  if (wordsOf(text).some((w) => asked.has(w))) return false;
  const inside = n.failures.filter((f) => f.rule === 'LN-01' && f.at[0] >= s.from && f.at[1] <= end);
  // Two of them can share a word, and a word counts once.
  const left = [...inside.map((f) => plain(f.found)).sort((a, b) => b.length - a.length)]
    .reduce((rest, phrase) => rest.replace(phrase, ' '), text)
    .replace(OFFER, ' ');
  return wordsOf(left).length <= wordsOf(text).length * (1 - MOSTLY);
}

const phrases: Step = (n) => {
  const { sources } = n.input;
  const asked = toldIn([sources.brief, ...sources.points, ...sources.verbatim]);
  return n.failures
    .filter((f) => f.rule === 'LN-01')
    .flatMap((f): Edit[][] => {
      const [from, to] = f.at;
      const phrase = plain(f.found);
      const word = PLAIN[phrase];
      const swap =
        word === undefined ? [] : [[{ from, to, with: /^\p{Lu}/u.test(f.found) ? large(word) : word }]];
      const s = n.sentences.find((x) => x.from <= from && from < x.from + x.text.length);
      if (s === undefined) return swap;
      const end = s.from + s.text.length;
      const after = n.text.slice(to, end);
      const able = WONDERS.test(phrase) && from === s.from ? ABLE.exec(after) : null;
      if (able !== null) {
        const [all, who = '', can = ''] = able;
        const asks = starts(n, `${can.toLowerCase()} ${who === 'i' ? 'I' : who} `);
        const stops = /[.!?]*$/.exec(s.text)?.[0].length ?? 0;
        const mark = { from: end - stops, to: end, with: '?' };
        return [[{ from, to: to + all.length, with: asks }, mark]];
      }
      if (!EMPTY.test(phrase)) return swap;
      const ways: Edit[][] = [];
      if (from === s.from) {
        const lead = phrase.endsWith(' that') ? /^\s+/.exec(after) : LEAD.exec(after);
        const rest = lead === null ? '' : after.slice(lead[0].length);
        if (lead !== null && !isRest(rest)) ways.push([cutTo(n, from, to + lead[0].length)]);
      }
      const comma = /,\s*$/.exec(n.text.slice(s.from, from));
      if (comma !== null && hasNoMore(after)) ways.push([cut(from - comma[0].length, to)]);
      if (sharesNothing(n, s, asked)) ways.push([cut(s.from, end)]);
      return [...ways, ...swap];
    });
};

const ends: Step = (n) => {
  const wants = (want: string): boolean => n.failures.some((f) => f.rule === 'LN-06' && f.want === want);
  const [opening, closing] = [openingOf(n.text), closingOf(n.text)];
  return [
    ...(opening !== null && wants(NO_GREETING)
      ? [[cutTo(n, 0, opening.to + (/^\s*/.exec(n.text.slice(opening.to))?.[0].length ?? 0))]]
      : []),
    ...(closing !== null && wants(NO_CLOSING) ? [[cut(closing.from, closing.to)]] : []),
  ];
};

const format: Step = (n) => {
  if (!n.failures.some((f) => f.rule === 'LN-09')) return [];
  const pairs = [...n.text.matchAll(/\*\*([^*\n]+)\*\*|__([^_\n]+)__|`([^`\n]+)`/g)];
  return [
    [
      ...pairs.map((m) => ({
        ...{ from: m.index, to: m.index + m[0].length },
        with: m[1] ?? m[2] ?? m[3] ?? '',
      })),
      ...[
        ...n.text.matchAll(/<\/?[a-z][^>\n]*>|^#{1,6}\s+|^\s*(?:subject|betreff|asunto|objet)\s*:.*\n+/gimu),
      ].map((m) => cut(m.index, m.index + m[0].length)),
    ],
  ];
};

/** The white space around it goes along. */
const around = (text: string, at: number, length: number): [from: number, to: number] => {
  const before = /[^\S\n]*$/u.exec(text.slice(0, at))?.[0].length ?? 0;
  const after = /^[^\S\n]*/u.exec(text.slice(at + length))?.[0].length ?? 0;
  return [at - before, at + length + after];
};
/** Two sentences where there was a mark between two clauses. */
const parted = (n: Now, from: number, to: number): Edit => {
  const edit = cutTo(n, from, to);
  return { ...edit, with: `. ${edit.with}` };
};
const isOpen = (text: string, from: number, to: number): boolean =>
  !/[\p{L}\p{N}"')\]]$/u.test(text.slice(0, from)) || /^(?:\n|$)/.test(text.slice(to));

const dashes: Step = (n) => {
  if (n.input.voice.features.dashes) return [];
  const found = dashesIn(n.text).map((m) => around(n.text, m.index, m[0].length));
  const edits = (split: boolean): Edit[] =>
    found.map(([from, to]) => {
      if (isOpen(n.text, from, to)) return { from, to, with: ' ' };
      const line = n.text.slice(n.text.lastIndexOf('\n', from) + 1);
      const isAlone = dashesIn(line.split('\n', 1)[0] ?? '').length === 1;
      return split && isAlone && CLAUSE.test(n.text.slice(to))
        ? parted(n, from, to)
        : { from, to, with: ', ' };
    });
  return [edits(true), edits(false)];
};

const marks: Step = (n) => {
  const f = n.input.voice.features;
  const isOne = n.sentences.length === 1;
  const surplus = [...n.text.matchAll(/!+/g)].flatMap((m, i): Edit[] => {
    const at = { from: m.index, to: m.index + m[0].length };
    const isAsked = /\?$/.test(n.text.slice(0, at.from)) || n.text[at.to] === '?';
    if (i < f.exclamations) return m[0].length > 1 ? [{ ...at, with: '!' }] : [];
    return [{ ...at, with: isAsked || (isOne && f.endStop === 'never') ? '' : '.' }];
  });
  const semicolons = [...n.text.matchAll(/[^\S\n]*;[^\S\n]*/g)].map((m) =>
    parted(n, m.index, m.index + m[0].length),
  );
  const dots = [...n.text.matchAll(/[^\S\n]*(?:…|\.{3,})[^\S\n]*/g)].map((m): Edit => {
    const to = m.index + m[0].length;
    const next = n.text.slice(to);
    if (/^(?:\n|$)/.test(next)) return { from: m.index, to, with: isOne && f.endStop === 'never' ? '' : '.' };
    if (/^[.!?,]/.test(next)) return cut(m.index, to);
    return /^\p{Ll}/u.test(next) && !CLAUSE.test(next)
      ? { from: m.index, to, with: ', ' }
      : parted(n, m.index, to);
  });
  return [surplus, f.semicolons ? [] : semicolons, f.ellipses ? [] : dots];
};

/** The one line of a short message ends as the owner ends it. */
const stop: Step = (n) => {
  const { endStop } = n.input.voice.features;
  const line = n.body.trimEnd();
  const end = n.bodyFrom + line.length;
  if (n.sentences.length !== 1 || line.trimStart().includes('\n')) return [];
  if (endStop === 'never' && /[^.]\.$/.test(line)) return [[cut(end - 1, end)]];
  return endStop === 'always' && !/[.!?…]["')\]]*$/u.test(line) ? [[{ from: end, to: end, with: '.' }]] : [];
};

const capitals: Step = (n) => {
  const upper = n.failures
    .filter((f) => f.rule === 'LN-05' && f.want === CAPITAL)
    .flatMap((f): Edit[] => {
      const at = f.at[0] + n.text.slice(...f.at).search(/\p{L}/u);
      return [{ from: at, to: at + 1, with: large(n.text.slice(at, at + 1)) }];
    });
  if (n.input.voice.features.capitals === 'standard') return [upper];
  const names = new Set(n.input.sources.names.flatMap(wordsOf));
  return [
    n.sentences.flatMap((s): Edit[] => {
      const [word = ''] = wordsOf(s.text);
      const at = s.from + s.text.indexOf(word);
      const isOwn = names.has(word) || /^I(?:['’]|$)/.test(word) || /^\p{Lu}[\p{Lu}\p{N}]/u.test(word);
      return isOwn || !/^\p{Lu}/u.test(word)
        ? []
        : [{ from: at, to: at + 1, with: word[0]?.toLowerCase() ?? '' }];
    }),
  ];
};

const shortForms: Step = (n) => [
  n.failures
    .filter((f) => f.rule === 'LN-04')
    .flatMap((f): Edit[] => {
      const [from, to] = f.at;
      const found = n.text.slice(from, to);
      const form =
        n.input.voice.features.contractions === 'always'
          ? shortForm(found)
          : fullForm(found, n.text.slice(to));
      return form === null ? [] : [{ from, to, with: form }];
    }),
];

const emoji: Step = (n) => {
  const most = { none: 0, rare: 1, ok: Infinity }[n.input.voice.features.emoji];
  return [
    emojiIn(n.text).flatMap((m, i) => {
      if (i < most) return [];
      const [from, to] = around(n.text, m.index, m[0].length);
      const isInside = /\S$/.test(n.text.slice(0, from)) && /^[\p{L}\p{N}]/u.test(n.text.slice(to));
      return [{ from, to, with: isInside ? ' ' : '' }];
    }),
  ];
};

const STEPS: readonly Step[] = [...[format, ends, phrases, dashes, marks, emoji, shortForms, capitals, stop]];
/** A phrase of the lists is what gives a machine away, so a text that got too short without one is still the better one. */
const WEIGHT: Partial<Record<LintFailure['rule'], number>> = { 'LN-01': 3, 'LN-02': 3 };
const weightOf = (failures: readonly LintFailure[]): number =>
  failures.reduce((sum, f) => sum + (WEIGHT[f.rule] ?? 1), 0);
const MOST_ROUNDS = 12;

export interface Mended {
  text: string;
  subject?: string;
  checked: ReturnType<typeof lint>;
}
/**
 * What code can put right in a text that no model writes again: the phrases that say nothing, the marks, the short forms
 * and the like. Each step stays only when the lint then finds less, and never when a fact, or a word that was to be kept,
 * went with it. What code cannot judge, as a figure that no source has, stays where it is and is named on the card.
 */
export function mend(input: LintInput): Mended {
  let best = { text: input.text, checked: lint(input) };
  const tryOut = (text: string): boolean => {
    if (text === '' || text === best.text || !keepsFacts(best.text, text)) return false;
    const checked = lint({ ...input, text });
    if (weightOf(checked.failures) >= weightOf(best.checked.failures)) return false;
    best = { text, checked };
    return true;
  };
  for (const step of STEPS)
    for (let round = 0; round < MOST_ROUNDS && !best.checked.passed; round++) {
      const now = nowOf(input, best.text, best.checked.failures);
      const kept = keptIn(input, now.text);
      if (!step(now).some((edits) => tryOut(tidy(applied(now.text, edits, kept))))) break;
    }
  if (input.subject === undefined) return best;
  const subject = subjectOf(input.subject, input);
  const checked = lint({ ...input, text: best.text, subject });
  return checked.failures.length < best.checked.failures.length
    ? { text: best.text, checked, subject }
    : { ...best, subject: input.subject };
}

function nowOf(input: LintInput, text: string, failures: readonly LintFailure[]): Now {
  const { body, from } = bodyWithin(text);
  const sentences = sentencesOf(body).map((s) => ({ ...s, from: from + s.from }));
  return { input, text, body, bodyFrom: from, sentences, failures };
}

/** Where nothing may change: the words to be kept. Of a figure, a date and a link only the capitals may. */
function keptIn(input: LintInput, text: string): Kept[] {
  const verbatim = input.sources.verbatim
    .map((v) => v.normalize('NFC').trim())
    .filter((v) => v !== '')
    .flatMap((v): Kept[] => {
      const at = text.indexOf(v);
      return at < 0 ? [] : [{ from: at, to: at + v.length, whole: true }];
    });
  const facts = specificsOf(text).filter(isTelling);
  return [...verbatim, ...facts.map((s) => ({ from: s.at, to: s.at + s.text.length, whole: false }))];
}
interface Kept {
  from: number;
  to: number;
  whole: boolean;
}
const keepsFacts = (before: string, after: string): boolean => {
  const keys = new Set(specificsOf(after).flatMap((s) => s.keys));
  return specificsOf(before)
    .filter(isTelling)
    .every((s) => s.keys.some((k) => keys.has(k)));
};

function applied(text: string, edits: readonly Edit[], kept: readonly Kept[]): string {
  const isCase = (e: Edit): boolean => text.slice(e.from, e.to).toLowerCase() === e.with.toLowerCase();
  const allowed = edits
    .filter((e) => !kept.some((k) => e.from < k.to && e.to > k.from && (k.whole || !isCase(e))))
    .sort((a, b) => a.from - b.from);
  let [done, at] = ['', 0];
  for (const e of allowed) {
    if (e.from < at) continue;
    done += text.slice(at, e.from) + e.with;
    at = e.to;
  }
  return done + text.slice(at);
}

/** A subject in the capitals of a sentence, and without a mark at its end. */
function subjectOf(subject: string, { sources: s }: LintInput): string {
  const texts = [s.brief, ...s.points, ...s.verbatim, s.thread ?? '', ...s.names];
  const names = new Set(texts.flatMap((t) => t.match(/\p{Lu}[\p{L}'’-]+/gu) ?? []));
  const isName = (word: string): boolean => names.has(word) || specificsOf(word).length > 0;
  return subject
    .replace(/[.!]+$/, '')
    .replace(/(?<=\s)\p{Lu}\p{Ll}+/gu, (word) => (isName(word) ? word : word.toLowerCase()));
}
