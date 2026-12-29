import { fullForms, shortForms } from './contractions.ts';
import type { Checked } from './lint.ts';
import { dashesIn, emojiIn } from './lint.ts';
import { closingForms, closingOf, openingForms, openingOf } from './mirror.ts';
import { SMALL_WORDS, normalise, phraseIn, plain, sharedRun, wordsOf } from './normalise.ts';
import { ofItself } from './of-itself.ts';
import { isTelling, specificsOf, statedIn } from './specifics.ts';
import type { LintFailure } from './types.ts';

type Hit = Omit<LintFailure, 'rule'>;
type Rule = (c: Checked) => Hit[];

/** Of what was found in the normal form of the text: where it stands in the text itself. */
function hit(c: Checked, from: number, to: number, want: string): Hit {
  const at: [number, number] = [c.normal.at[from] ?? 0, c.normal.at[to] ?? c.text.length];
  return { found: c.text.slice(...at), at, want };
}
const whole = (c: Checked, want: string, found = c.text): Hit => ({ found, at: [0, c.text.length], want });
const at = (from: number, text: string, want: string): Hit => ({
  found: text,
  at: [from, from + text.length],
  want,
});

/** What the owner gave to be kept as it is, and how the owner writes himself, is never wrong. */
function isOwn(c: Checked, phrase: RegExp): boolean {
  return [
    ...c.sources.verbatim,
    ...c.ownLast,
    ...c.exemplars.filter((e) => e.source === 'owner_written').map((e) => e.text),
  ]
    .map(plain)
    .some((t) => t.search(phrase) >= 0);
}

const banned: Rule = (c) => {
  const lists = c.antislop.lists.filter(
    (l) => l.lang === c.language && (l.registers?.includes(c.voice.register) ?? true),
  );
  const phrases = [
    ...lists.flatMap((l) => l.phrases),
    ...c.voice.banned,
    // The owner took it out of another message. An answer to one that has it cannot do without.
    ...(c.taken ?? []).filter((p) => ![c.sources.thread, c.sources.answers].some((s) => holds(s, p))),
  ];
  const found = [...new Set(phrases)].flatMap((phrase) => {
    const form = phraseIn(phrase);
    const hits = [...c.normal.text.matchAll(form)];
    if (hits.length === 0 || isOwn(c, phraseIn(phrase)) || given(c).some((s) => holds(s, phrase))) return [];
    return hits.map((m) => hit(c, m.index, m.index + m[0].length, 'say it in plain words, or leave it out'));
  });
  // "feel free to reach out" holds "reach out": one line says both.
  return found.filter(
    (f) =>
      !found.some(
        (o) => o !== f && o.at[0] <= f.at[0] && o.at[1] >= f.at[1] && o.found.length > f.found.length,
      ),
  );
};
const holds = (text: string | undefined, phrase: string): boolean =>
  text !== undefined && plain(text).search(phraseIn(phrase)) >= 0;
/** What the message is to say. Its words stand, whatever a rule thinks of them. */
const given = ({ sources: s }: Checked): string[] => [s.brief, ...s.points, ...s.verbatim];

const HAS_LETTER = /[\p{L}\p{N}]/u;
/** The sentence that it stands in was given in these very signs. */
export function isGiven(c: Checked, h: Hit): boolean {
  const [from, to] = h.at;
  const sentence = c.sentences.find((s) => {
    const start = c.bodyFrom + s.from;
    return from < start + s.text.length + 1 && to > start;
  });
  if (sentence === undefined) return false;
  const start = c.bodyFrom + sentence.from;
  if (to - from > sentence.text.length + 1) return false;
  const text = c.text.slice(start, Math.max(to, start + sentence.text.length)).normalize('NFC');
  // The full stop is that of the sentence, and a brief can do without.
  const words = text.replace(/\.$/, '').trim();
  return (
    words !== '' &&
    // A brief is a note, and small letters there say nothing of the message.
    (h.want === CAPITAL ? c.sources.verbatim : given(c)).some((s) => {
      const source = s.normalize('NFC');
      const i = source.indexOf(words);
      return (
        i >= 0 && !HAS_LETTER.test(source[i - 1] ?? ' ') && !HAS_LETTER.test(source[i + words.length] ?? ' ')
      );
    })
  );
}

const construction: Rule = (c) =>
  c.antislop.constructions
    .filter((k) => k.lang === c.language && (k.registers?.includes(c.voice.register) ?? true))
    .flatMap((k) => {
      const hits = [...c.normal.text.matchAll(k.pattern)].filter((m) => !isAsked(c, m));
      return hits.length <= k.max
        ? []
        : hits
            .slice(k.max)
            .map((m) => hit(c, m.index, m.index + m[0].length, 'say the one thing you mean, plainly'));
    });

/** Bare facts in that form: each word up to the end of the sentence that tells something is in what was given. */
function isAsked(c: Checked, m: RegExpExecArray): boolean {
  const rest = c.normal.text.slice(m.index + m[0].length);
  const telling = (text: string): string[] =>
    wordsOf(plain(text))
      .filter((w) => !SMALL_WORDS.has(w))
      .map((w) => w.replace(/(?:'s|e?s|ed|ing)$/, ''));
  const said = new Set(given(c).flatMap(telling));
  const words = telling(m[0] + (/^[^.!?\n]*/.exec(rest)?.[0] ?? ''));
  return words.length > 0 && words.every((w) => said.has(w));
}

const sentenceLength: Rule = (c) => {
  if (!c.hasMeasure || c.sentences.length === 0) return [];
  const [least, most] = c.voice.features.sentenceWords;
  const lengths = c.sentences.map((s) => wordsOf(s.text).length);
  const { mean } = c.features;
  const long = c.sentences.filter((_, i) => (lengths[i] ?? 0) > most * 1.5);
  const want = `sentences of ${least} to ${most} words`;
  if (long.length > c.sentences.length / 5) return long.map((s) => at(c.bodyFrom + s.from, s.text, want));
  // One short sentence is a short message, and no way to write.
  if (mean > most || (mean < least && lengths.length > 1))
    return [whole(c, want, `${Number(mean.toFixed(1))} words a sentence`)];
  if (lengths.length >= 5 && lengths.every((n) => Math.abs(n - mean) <= 2))
    return [whole(c, 'sentences of different lengths', `all of about ${Math.round(mean)} words`)];
  return [];
};

const contractions: Rule = (c) => {
  if (c.language !== 'en') return [];
  const wanted = c.voice.features.contractions;
  const verbatim = c.sources.verbatim.map(plain);
  const free = (text: string): boolean => !verbatim.some((v) => v.includes(text));
  if (wanted === 'always') {
    const full = fullForms(c.normal.text).filter((f) => free(f.text));
    return full.length <= 1 ? [] : full.map((f) => hit(c, f.at, f.at + f.text.length, 'the short form'));
  }
  if (wanted === 'never')
    return shortForms(c.normal.text)
      .filter((f) => free(f.text))
      .map((f) => hit(c, f.at, f.at + f.text.length, 'the full form'));
  return [];
};

const isLoose = (c: Checked): boolean => ['casual', 'close'].includes(c.voice.register);
export const CAPITAL = 'a capital at the beginning of a sentence';
const punctuation: Rule = (c) => {
  const f = c.voice.features;
  const hits: Hit[] = [];
  const marks = [...c.text.matchAll(/!+/g)];
  if (c.features.exclamations > f.exclamations)
    hits.push(
      ...marks
        // Where one is fine, two in a row are not.
        .filter((m, i) => i >= f.exclamations || m[0].length > 1)
        .map((m) =>
          at(m.index, m[0], f.exclamations === 0 ? 'no exclamation mark' : `at most ${f.exclamations}`),
        ),
    );
  if (!f.semicolons) hits.push(...[...c.text.matchAll(/;/g)].map((m) => at(m.index, ';', 'no semicolon')));
  if (!f.dashes)
    hits.push(
      ...dashesIn(c.text)
        // Between friends "at 7 - bring wine" is how one types.
        .filter((m) => !(isLoose(c) && m[0].trim() === '-'))
        .map((m) => at(m.index, m[0], 'no dash: a comma, or two sentences')),
    );
  if (!f.ellipses)
    hits.push(...[...c.text.matchAll(/…|\.{3,}/g)].map((m) => at(m.index, m[0], 'no dots at the end')));
  const line = c.body.trim();
  if (!line.includes('\n') && c.sentences.length === 1) {
    if (f.endStop === 'never' && /[^.]\.$/.test(line)) hits.push(whole(c, 'no full stop at the end', line));
    if (f.endStop === 'always' && !/[.!?…]["')\]]*$/u.test(line))
      hits.push(whole(c, 'a full stop at the end', line));
  }
  // A name of a product keeps its own letters, and a link has none of ours.
  const opening = openingOf(c.text);
  // In German a comma after the greeting goes on with a small letter, on a new line too.
  const goesOn = opening?.inline === true || (c.language === 'de' && /,\s*$/.test(opening?.text ?? ''));
  const starts = c.sentences.flatMap((s, i) => {
    // "Hey Tom, are you in?" is one sentence, and an item of a list is none.
    if ((i === 0 && goesOn) || /(?:^|\n)\s*(?:[-*•]|\d+[.)])\s+$/u.test(c.body.slice(0, s.from))) return [];
    const word = /^[^\s]+/u.exec(s.text)?.[0] ?? '';
    const letter = /^["'(]*(\p{L})/u.exec(word)?.[1];
    return letter === undefined || /\p{Ll}\p{Lu}|[@/]|\.\p{L}/u.test(word) ? [] : [{ s, word, letter }];
  });
  // "ok" and "on it" are whole messages.
  const isWord = isLoose(c) && wordsOf(c.text).length <= 2;
  if (f.capitals === 'standard' && !isWord)
    hits.push(
      ...starts
        .filter((x) => /\p{Ll}/u.test(x.letter))
        .map((x) => at(c.bodyFrom + x.s.from, x.word, CAPITAL)),
    );
  else if (
    f.capitals === 'lower' &&
    starts.filter((x) => /\p{Lu}/u.test(x.letter)).length > starts.length / 2
  )
    hits.push(whole(c, 'small letters at the beginning of sentences', starts[0]?.word ?? ''));
  return hits;
};

export const NO_GREETING = 'no greeting';
export const NO_CLOSING = 'no sign-off';
const ends: Rule = (c) => {
  if (!c.hasMeasure) return [];
  const own = { opens: openingOf(c.text), closes: closingOf(c.text) };
  const [opens, closes] = c.opensThread
    ? [openingForms(c.voice.features.greeting), closingForms(c.voice.features.signOff)]
    : habits(c);
  const check = (part: 'opens' | 'closes', forms: readonly string[] | null): Hit[] => {
    if (forms === null) return [];
    const there = own[part];
    const [what, none] =
      part === 'opens' ? (['greeting', NO_GREETING] as const) : (['sign-off', NO_CLOSING] as const);
    if (there === null)
      return forms.includes('') || forms.length === 0
        ? []
        : [whole(c, `${what} as the owner writes it: ${shown(forms)}`, none)];
    if (forms.every((f) => f === '')) return [{ found: there.text, at: [there.from, there.to], want: none }];
    return forms.includes(there.form)
      ? []
      : [
          {
            found: there.text,
            at: [there.from, there.to],
            want: `${what} as the owner writes it: ${shown(forms)}`,
          },
        ];
  };
  return [...check('opens', opens), ...check('closes', closes)];
};
const shown = (forms: readonly string[]): string =>
  [...new Set(forms.filter((f) => f !== ''))].map((f) => `"${f.replaceAll('\n', ' / ')}"`).join(' or ');
/** In a reply: those of the owner's last messages, else those of the chosen replies, else nothing says how. */
function habits(c: Checked): [string[] | null, string[] | null] {
  if (c.mirror !== null) return [c.mirror.opens, c.mirror.closes];
  const replies = c.exemplars.filter((e) => e.task === c.task).map((e) => e.text);
  if (replies.length === 0) return [null, null];
  return [replies.map((t) => openingOf(t)?.form ?? ''), replies.map((t) => closingOf(t)?.form ?? '')];
}

const emoji: Rule = (c) => {
  const most = { none: 0, rare: 1, ok: Infinity }[c.voice.features.emoji];
  return emojiIn(c.text)
    .slice(Math.min(most, 1_000))
    .map((m) => at(m.index, m[0], most === 0 ? 'no emoji' : 'one emoji at most'));
};

const length: Rule = (c) => {
  if (!c.hasMeasure || (c.thin && c.mirror === null)) return [];
  const { words } = c.features;
  // The owner's last two can be one line and one page, and then anything between them is theirs.
  const own = c.mirror?.words ?? [];
  return words >= Math.min(c.length / 2, ...own) && words <= Math.max(c.length * 2, ...own)
    ? []
    : [whole(c, `about ${c.length} words`, `${words} words`)];
};

const FORMAT: readonly [RegExp, string][] = [
  [/\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`|<\/?[a-z][^>\n]*>/giu, 'plain text without markup'],
  [/^#{1,6}\s.*$/gmu, 'no heading'],
  [
    /\[[\p{L}][\p{L}\s'’/-]{1,40}\]|\{\{?[^}\n]{1,40}\}?\}|<(?:name|date|time)>/giu,
    'the thing itself, and nothing to fill in',
  ],
  [/^\s*(?:subject|betreff|asunto|objet)\s*:.*$/gimu, 'no line with a subject'],
  [/^>.*$|^on .{5,80} wrote:$/gimu, 'nothing quoted'],
];
const format: Rule = (c) => [
  ...FORMAT.flatMap(([form, want]) =>
    [...c.text.matchAll(form)]
      .filter((m) => !c.sources.verbatim.some((v) => v.includes(m[0])))
      .map((m) => at(m.index, m[0], want)),
  ),
  ...(c.voice.features.lists
    ? []
    : [...c.text.matchAll(/^\s*(?:[-*•]|\d+[.)])\s+\S.*$/gmu)].map((m) =>
        at(m.index, m[0], 'sentences and no list'),
      )),
];

const SAME_WORDS = 8;
const copied: Rule = (c) => {
  const { words, from } = placed(c, c.body, c.bodyFrom);
  const verbatim = c.sources.verbatim.map((v) => wordsOf(plain(v)).join(' '));
  return earlier(c).flatMap((text) => {
    const run = sharedRun(words, wordsOf(plain(text)));
    if (run.length < SAME_WORDS) return [];
    const said = words.slice(run.from, run.from + run.length).join(' ');
    if (verbatim.some((v) => v.includes(said))) return [];
    const [start = 0, end = c.text.length] = [from[run.from]?.[0], from[run.from + run.length - 1]?.[1]];
    return [
      {
        found: c.text.slice(start, end),
        at: [start, end],
        want: 'other words than in an earlier message',
      } satisfies Hit,
    ];
  });
};
/** The words of a part of the text in their normal form, each with its place. */
function placed(c: Checked, part: string, offset: number): { words: string[]; from: [number, number][] } {
  const normal = normalise(part);
  const found = [...normal.text.matchAll(/[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu)];
  return {
    words: found.map((m) => m[0]),
    from: found.map((m) => [
      offset + (normal.at[m.index] ?? 0),
      Math.min(c.text.length, offset + (normal.at[m.index + m[0].length - 1] ?? 0) + 1),
    ]),
  };
}

const textsOf = ({ sources: s }: Checked): string[] => [
  ...[s.brief, ...s.points, ...s.verbatim, s.subject ?? '', s.thread ?? '', s.answers ?? ''],
];
const earlier = (c: Checked): string[] => [
  ...c.exemplars.map((e) => e.text),
  ...c.ownLast,
  ...(c.earlier ?? []),
];
const FROM_EARLIER = 'leave it out: it belongs to an earlier message';

const invented: Rule = (c) => {
  const [known, before] = [statedIn(textsOf(c)), statedIn(earlier(c))];
  return [...specificsOf(c.text), ...inSubject(c)]
    .filter((s) => isTelling(s) && !s.keys.some((k) => known.has(k) || before.has(k)))
    .map((s) => at(s.at, s.text, 'leave it out, or name it in "missing": no source says it'));
};
const inSubject = (c: Checked): ReturnType<typeof specificsOf> =>
  specificsOf(c.subject ?? '').map((s) => ({ ...s, at: 0 }));

const carried: Rule = (c) => {
  const [known, before] = [statedIn(textsOf(c)), statedIn(earlier(c))];
  const figures = specificsOf(c.text)
    .filter((s) => isTelling(s) && !s.keys.some((k) => known.has(k)) && s.keys.some((k) => before.has(k)))
    .map((s) => at(s.at, s.text, FROM_EARLIER));
  const said = new Set([...textsOf(c), ...c.sources.names].flatMap((t) => wordsOf(plain(t))));
  const names = new Set(
    earlier(c)
      .flatMap((t) => namesIn(t, c))
      .filter((n) => !said.has(n)),
  );
  const found = [...c.text.matchAll(/\p{Lu}[\p{L}'’-]+/gu)].filter((m) => names.has(bare(m[0])));
  return [...figures, ...found.map((m) => at(m.index, m[0], FROM_EARLIER))];
};
const bare = (word: string): string => plain(word).replace(/'s$/, '');
/** Words with a capital that name nobody. */
export const NO_NAME: ReadonlySet<string> = new Set(
  "i i'm i'll i've i'd ok pm am tv pdf usa uk eu english german french monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december".split(
    ' ',
  ),
);
/** Whoever a message greets, and words with a capital in the middle of a sentence. In German those are its nouns. */
function namesIn(text: string, { language, people = [] }: Checked): string[] {
  const greeted =
    openingOf(text)
      ?.text.match(/\p{Lu}[\p{L}'’-]+/gu)
      ?.slice(1) ?? [];
  const large = [...text.matchAll(/(?<=[\p{Ll}\p{N},]["')]?\s)\p{Lu}[\p{L}'’-]+/gu)].map((m) => m[0]);
  const known = new Set(people.flatMap((n) => wordsOf(plain(n))));
  const inside = language === 'de' ? large.filter((w) => known.has(bare(w))) : large;
  return [...greeted, ...inside].map(bare).filter((w) => !NO_NAME.has(w));
}

const lost: Rule = (c) => {
  const text = c.text.normalize('NFC');
  const missing = c.sources.verbatim
    .filter((v) => !text.includes(v.normalize('NFC').trim()))
    .map((v) => whole(c, 'keep it exactly as it was given', v));
  const there = statedIn([c.text, c.subject ?? '']);
  const facts = c.sources.points
    .flatMap(specificsOf)
    .filter((s) => isTelling(s) && !s.keys.some((k) => there.has(k)))
    .map((s) => whole(c, 'say it: it is in the points', s.text));
  return [...missing, ...facts];
};

const SAME_AS_ASKED = 6;
const echo: Rule = (c) => {
  const [first] = c.sentences;
  if (c.sources.answers === undefined || first === undefined) return [];
  const run = sharedRun(wordsOf(plain(first.text)), wordsOf(plain(c.sources.answers)));
  return run.length < SAME_AS_ASKED
    ? []
    : [at(c.bodyFrom + first.from, first.text, 'begin with the answer and do not repeat what they wrote')];
};

const MOST_IN_SUBJECT = 8;
const subject: Rule = (c) => {
  if (c.subject === undefined) return [];
  const words = wordsOf(c.subject);
  const names = new Set(
    textsOf(c)
      .concat(c.sources.names)
      .flatMap((t) => t.match(/\p{Lu}[\p{L}'’-]+/gu) ?? []),
  );
  const large = words.filter((w, i) => /^\p{Lu}\p{Ll}/u.test(w) && (i === 0 || !names.has(w)));
  const wrong =
    words.length === 0
      ? 'a subject'
      : words.length > MOST_IN_SUBJECT
        ? `a subject of at most ${MOST_IN_SUBJECT} words`
        : large.length >= 3 && large.length === words.filter((w) => /^\p{L}/u.test(w)).length
          ? 'capitals only where a sentence has them'
          : /[:;\u2013\u2014]|\s-\s|[.!]$/u.test(c.subject)
            ? 'a subject without a colon, a dash or a mark at the end'
            : null;
  return wrong === null ? [] : [{ found: c.subject, at: [0, 0], want: wrong }];
};

/** The writer is the owner, whatever wrote it. A brief is the model's own note, so nothing in one excuses it (R-547). */
export const OF_ITSELF = 'LN-16';
const itself: Rule = (c) => {
  const owner = c.sources.owner === undefined ? [] : [c.sources.owner];
  const want = 'say it as the owner, in the first person, and nothing of a program, an assistant or a helper';
  return [
    ...ofItself(c.text, owner).map((f) => ({ ...f, want })),
    ...ofItself(c.subject ?? '', owner).map((f): Hit => ({ found: f.found, at: [0, 0], want })),
  ];
};

/** In the order of the table of the plan. */
export const RULES: readonly [`LN-${string}`, Rule][] = [
  ['LN-01', banned],
  ['LN-02', construction],
  ['LN-03', sentenceLength],
  ['LN-04', contractions],
  ['LN-05', punctuation],
  ['LN-06', ends],
  ['LN-07', emoji],
  ['LN-08', length],
  ['LN-09', format],
  ['LN-10', copied],
  ['LN-11', invented],
  ['LN-12', carried],
  ['LN-13', lost],
  ['LN-14', echo],
  ['LN-15', subject],
  [OF_ITSELF, itself],
];
