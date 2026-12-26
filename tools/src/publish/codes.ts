/**
 * Takes the codes of the working plan out of a text: rulings (R-101), requirements (SEC-040, ST-12), lanes (L06) and the
 * numbers of their rules. Nobody outside can look them up. A code in brackets goes; one that a sentence needs becomes the
 * words of `phrases.json`; one that stands as a value becomes its short name, the same in every file. What no rule can say
 * well is told as left over, for a person to read.
 */
export interface Phrases {
  /** A lane: the words for a sentence, and the short name for a value. */
  lanes: Readonly<Record<string, readonly [words: string, name: string]>>;
  /** A ruling or a requirement: the words for a sentence. */
  rules: Readonly<Record<string, string>>;
}

export interface Left {
  line: number;
  text: string;
}

const LANE = 'L\\d{2}[a-k]?';
/** Rulings and requirements; findings of audits, which begin with two letters; entries of the list of changes. */
const RULE =
  '(?:(?:R|SEC|ST|SH|BR|EV|GW|HS|LN|MC|OA|TK)-\\d{1,4}|(?:audit |round-[A-D] )N\\d{1,2}|OJ\\d{1,2}|K\\d{2}-\\d{1,2}|L\\d{2}[a-k]?-A\\d{1,2}|(?:CHANGES|entry|entries) \\d{3}(?:(?:,| and| to|, and) \\d{3})*)';
/** In a comment only: elsewhere `D12` and `E5` are cells of a table, or part of a message in a test. */
const LOOSE = '(?:[DE]\\d{1,3}|[AFMNQSV]\\d{1,2})';
const NUMBERS = '\\d+[a-z]?(?:(?:,| and| to| or|, and)? \\d+[a-z]?)*';
const PLACE = `(?:points?|rules?|rulings?|parts?|steps?|rows?|sections?|gates?|questions?|risks?) ${NUMBERS}(?: of the (?:lane|brief|plan))?`;
/** The end of a line inside a comment, with the mark that begins the next one. */
const GAP = '(?:[ \\t]*\\n[ \\t]*(?:\\*(?!/)|///?|#|--)?[ \\t]*|[ \\t]+)';

const between = (code: string): string =>
  `(?:the audit of |audit |standing |see |by |after |of |from |as |lane |lanes |spike |accepted |in )*(?:${code}|${PLACE})(?:'s)?`;
const aside = (code: string, before = `(?:${GAP})?`): RegExp =>
  new RegExp(
    `${before}\\(${between(code)}(?:(?:,${GAP}and${GAP}|,${GAP}|;${GAP}|${GAP}(?:and|to|or|of)${GAP}|${GAP}|/)${between(code)})*\\)`,
    'g',
  );
const STRICT_ASIDE = aside(`${LANE}|${RULE}`);
/** With a gap before it, as `SUM(A1)` is a formula. */
const LOOSE_ASIDE = aside(`${LANE}|${RULE}|${LOOSE}`, GAP);
/** `(before the page opens, R-101, step 2)` keeps its words. */
const TAIL = new RegExp(`(?:[,;:]${GAP}${between(`${LANE}|${RULE}`)})+(?=\\))`, 'g');
/** `(R-101: before the page opens)` too. */
const HEAD = new RegExp(`(?<=\\()${between(`${LANE}|${RULE}`)}(?:,? ${PLACE})?[:;,] (?=[A-Za-z\`"])`, 'g');

const LABEL = new RegExp(
  `((?:^|\\n)[ \\t]*(?://+|/\\*\\*?|\\*|#|--)[ \\t]*(?:-- )?|@Test\\("|test\\((?:\\n\\s*)?['"\`])(?:lane )?(?:${LANE}|${RULE}|${LOOSE}(?=[:/]))(?:(?:, | and | to |/)(?:${LANE}|${RULE}|${PLACE}|\\d))*(?: \\([^()\\n]{1,20}\\)| control| leftover|, (?:first|second) half)?[:.;] (["“]?\\w)`,
  'g',
);
/** A comment that ends in codes, or holds nothing else. */
const ONLY = new RegExp(`[ \\t]*// (?:${RULE}|${LOOSE})(?:, (?:${RULE}|${LOOSE}))*$`, 'gm');
const LAST = new RegExp(`,(?: and)? ${RULE}(?:,(?: and)? (?:${RULE}|${PLACE}))*(?=$|[;.)]| \\|)`, 'gm');
const QUOTED_TEST = /(['"])(?:ST|SEC)-(\d+)\1/g;

/** A file of the plan with a section: " (docs/plan/06-verification.md, 4.13)". */
const PLAN_FILE = new RegExp(
  `(?:${GAP}(?:of|in|from))?${GAP}?\\(?\`?(?:docs/plan/)?0[1-68]-[a-z-]+\\.md\`?(?:,? (?:sections? )?\\d+(?:\\.\\d+)*)?\\)?`,
  'g',
);
/** A lane is a piece of the plan; for a reader it is a part. The two lanes that a run can take keep their name. */
const LANE_WORD = /(?<![\w.{`'"-]|[Nn]ative |[Rr]untime |other )lane(s?)(?![\w`?:'"(-])/g;

const COMMENT = /^\s*(?:\/\/|\/?\*|#|--)|\s(?:\/\/|\/\*\*?|#|--)\s|^\s*test\(['"`]/;
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** Whether a sentence begins at this place of a text. */
const begins = (text: string, at: number): boolean =>
  /(?:^|\n)[ \t]*(?:\/\/+|\/\*\*?|\*|#+|--)[ \t]*$/.test(text.slice(0, at))
    ? !/[\w,;'`]\s*\n[ \t]*(?:\/\/+|\*|#|--)[ \t]*$/.test(text.slice(0, at))
    : /[.:!?]\s$/.test(text.slice(Math.max(0, at - 2), at)) || /\/\*\*? $/.test(text.slice(0, at));

function inComments(text: string, from: RegExp, to: string | ((...parts: string[]) => string)): string {
  return text.replace(from, (all: string, ...rest: (string | number)[]) => {
    const at = rest.find((r) => typeof r === 'number') ?? 0;
    const line = text.slice(text.lastIndexOf('\n', at) + 1, text.indexOf('\n', at + all.length) >>> 0);
    if (!COMMENT.test(line)) return all;
    return typeof to === 'string' ? to : to(all, ...rest.map(String));
  });
}

/** A slice without words of its own has those of its lane. */
const laneOf = (p: Phrases, lane: string): readonly [string, string] | undefined =>
  p.lanes[lane] ?? p.lanes[lane.replace(/[a-k]$/, '')];

/** The same for the comments and the names of tests alone, each line by itself. */
export function withoutCodesInComments(text: string, phrases: Phrases): { text: string; left: Left[] } {
  const lines = text.split('\n').map((line, i) => {
    if (!COMMENT.test(line)) return { text: line, left: [] };
    const clean = withoutCodes(line, phrases);
    return { text: clean.text, left: clean.left.map((l) => ({ ...l, line: i + 1 })) };
  });
  return { text: lines.map((l) => l.text).join('\n'), left: lines.flatMap((l) => l.left) };
}

/** `keepLanes`: for the code that runs turns, where a lane is a word of the program. */
export function withoutCodes(
  text: string,
  phrases: Phrases,
  prose = false,
  keepLanes = false,
): { text: string; left: Left[] } {
  let out = text.replace(PLAN_FILE, '').replace(STRICT_ASIDE, '');
  out = prose ? out.replace(LOOSE_ASIDE, '') : inComments(out, LOOSE_ASIDE, '');
  out = out.replace(HEAD, '').replace(TAIL, '').replace(ONLY, '').replace(LAST, '');
  out = out.replace(LABEL, (_, before: string, first: string) => before + first.toUpperCase());

  out = out.replace(new RegExp(`(['"\`])(${LANE})\\1`, 'g'), (all, mark: string, lane: string) => {
    const name = laneOf(phrases, lane)?.[1];
    return name === undefined ? all : mark + name + mark;
  });
  out = out.replace(QUOTED_TEST, '$1isolation-$2$1');
  const words = (all: string, code: string, at: number, whole: string): string => {
    const known = laneOf(phrases, code)?.[0] ?? phrases.rules[code];
    if (known === undefined) return all;
    if (/\bthe $/i.test(whole.slice(0, at)) && known.startsWith('the ')) return known.slice(4);
    return begins(whole, at) ? capital(known) : known;
  };
  const named = (code: string): RegExp =>
    new RegExp(
      `(?<![\\w/.#$-])(?:[Ll]anes? |the (?:rules?|table|ruling) of (?=R-))?(${code})(?![\\w-])`,
      'g',
    );
  out = out.replace(named(LANE), words).replace(named(RULE), words);

  const part = (_: string, many = ''): string => `part${many}`;
  if (!keepLanes) out = prose ? out.replace(LANE_WORD, part) : inComments(out, LANE_WORD, part);

  const rest = new RegExp(
    `(?<![\\w/.#$-])(?:${LANE}|${RULE})(?![\\w-])|\\brules? \\d{1,2}\\b|\\bspike E\\d+`,
  );
  const left = out
    .split('\n')
    .flatMap((line, i) => (rest.test(line) ? [{ line: i + 1, text: line.trim() }] : []));
  return { text: out, left };
}
