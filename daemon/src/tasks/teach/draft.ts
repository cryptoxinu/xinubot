import { ASKING, DO, METHOD, STARTS_DO, WANTING } from '../route/cues.ts';
import { spokenPlainly } from '../route/spoken.ts';
import type { InputType, Span } from '../schema/types.ts';
import { sitesSaid } from './evidence.ts';
import type { Proposal } from './proposal.ts';
import { titleFrom } from './proposal.ts';
import type { Said } from './said.ts';

/** The parts of a sentence between commas, points and "and then". No point inside a name ends one. */
const CUT =
  /[.!?;:](?=\s|$)|,|\n|(?<!\p{L})(?:and then|and also|and finally|then|also|und dann|y luego|et puis)(?!\p{L})|\s(?=and (?:[a-z]+ ){0,1}(?:check|look|compare|gather|tell|give|show|never|always|leave|skip|list|sort|book|ask|find|send|write|use|put|read|open)\b)/giu;
const LEAD =
  /^(?:\s|and\b|then\b|also\b|first\b|finally\b|please\b|after that\b|next\b|you\b|und\b|[-–—•*]|\d+[.)])+/iu;
export function clauses(words: string, at: Span): Span[] {
  const out: Span[] = [];
  const part = words.slice(at.start, at.end);
  let from = 0;
  const add = (to: number): void => {
    const lead = LEAD.exec(part.slice(from, to))?.[0].length ?? 0;
    const start = from + lead;
    const text = part.slice(start, to).replace(/[\s,;:.]+$/u, '');
    if (/\p{L}{2}/u.test(text))
      out.push({ messageId: at.messageId, start: at.start + start, end: at.start + start + text.length });
    from = to;
  };
  for (const m of part.matchAll(CUT)) {
    if (m.index < from) continue;
    add(m.index);
    from = m.index + (m[0].trim() === '' || /^\s/u.test(m[0]) ? 0 : m[0].length);
  }
  add(part.length);
  return out;
}

const RULE =
  /(?<!\p{L})(?:always|never|only|do not|don't|don’t|nothing|no more than|at most|at least|under|below|above|over|must|must not|without|leave out|skip|exclude|sort|rank|immer|nie|niemals|nur|höchstens|siempre|nunca|solo|toujours|jamais)(?!\p{L})/iu;
const isRule = (words: string): boolean => RULE.test(words);

/** Words with a capital that are no names of places to look. */
const NO_PLACE = new Set(
  `i i'm i'd i'll i've monday tuesday wednesday thursday friday saturday sunday january february march april may june july
  august september october november december english german french spanish italian dutch euro euros pdf ok gps usd eur gbp
  also then never always only whenever when every if for and but use check look compare give tell find show add put sort
  take read open write list send book the a an my your this that these those here in at on from to with not no without drop skip plus instead remove forget leave exclude sort please
  prices from ok compare start stop go try once again more any all each both only show`.split(
    /\s+/,
  ),
);
const NAME =
  /(?<![\p{L}\p{N}])\p{Lu}[\p{L}\p{N}'’&]*(?:\.[a-z]{2,6}(?!\p{L}))?(?:[ -]\p{Lu}[\p{L}\p{N}'’&]*)*/gu;
const PLACE_BEFORE =
  /(?:\b(?:at|on|in|from|with|use|using|check|search|open|try|compare|into|look at|look on|via|and|or|add|bei|auf|en|chez|sur)|,)\s*(?:the |also )?$/iu;

/** The names of places in some of the owner's words: addresses, and names with a capital after "at", "check" or "and". */
const sitesIn = (said: readonly Said[], at: Span): { name: string; at: Span }[] =>
  sitesSaid(said)
    .filter((s) => s.at.messageId === at.messageId && s.at.start >= at.start && s.at.end <= at.end)
    .map((s) => ({ name: s.host, at: s.at }));
export function namesIn(said: readonly Said[], at: Span): { name: string; at: Span }[] {
  const words = said.find((s) => s.messageId === at.messageId)?.words ?? '';
  const found = sitesIn(said, at);
  for (const m of words.slice(at.start, at.end).matchAll(NAME)) {
    const start = at.start + m.index;
    const [first = ''] = m[0].toLowerCase().split(' ');
    const more = m[0].split(' ');
    const isCommon = NO_PLACE.has(first);
    if (isCommon && more.length < 2) continue;
    const from = isCommon ? start + first.length + 1 : start;
    const end = start + m[0].length;
    const before = words.slice(Math.max(0, from - 30), from);
    const isOpening = from === at.start;
    if (!PLACE_BEFORE.test(before) && !isCommon && !isOpening) continue;
    if (/\[vault: [^\]]*$/u.test(words.slice(0, from))) continue;
    if (found.some((f) => from < f.at.end && f.at.start < end)) continue;
    found.push({ name: words.slice(from, end), at: { messageId: at.messageId, start: from, end } });
  }
  return found.sort((a, b) => a.at.start - b.at.start);
}

const INPUTS: readonly [RegExp, readonly { name: string; type: InputType }[]][] = [
  [
    /(?<!\p{L})(?:flights?|fares?|travel|trips?|hotels?|award|train tickets?|rental|flug|reise|vuelo|viaje|vol)(?!\p{L})/iu,
    [
      { name: 'place', type: 'place' },
      { name: 'dates', type: 'days' },
    ],
  ],
  [
    /(?<!\p{L})(?:restaurants?|table for|eat out|dinner place)(?!\p{L})/iu,
    [
      { name: 'place', type: 'place' },
      { name: 'day', type: 'date' },
    ],
  ],
];

/**
 * A task out of the owner's words by code alone: for a model that is late, away or answers nothing of use. It is plain,
 * and nothing in it is more than what was said.
 */
export function draftOf(said: readonly Said[], places: readonly Span[]): Proposal {
  const spans =
    places.length > 0 ? places : said.map((s) => ({ messageId: s.messageId, start: 0, end: s.words.length }));
  const p: Proposal = {
    ...{ title: '', when: '', inputs: [], sources: [], steps: [], rules: [] },
    ...{ exact: false, result: { form: '', fields: [] } },
  };
  const textOf = (at: Span): string =>
    said.find((s) => s.messageId === at.messageId)?.words.slice(at.start, at.end) ?? '';
  for (const span of spans) {
    for (const at of clauses(said.find((s) => s.messageId === span.messageId)?.words ?? '', span)) {
      const words = textOf(at);
      const plain = spokenPlainly(words);
      const opens = ASKING.test(plain) || WANTING.test(plain);
      let looked = at;
      if (p.when === '' && opens) {
        const parted = opening(words);
        looked = { ...at, start: at.end - parted.rest.length };
        p.when = parted.when;
        if (parted.rest !== '') p.steps.push({ words: parted.rest });
      } else if (isRule(words)) p.rules.push({ words });
      else if (!METHOD.test(plain) || DO.test(plain) || STARTS_DO.test(plain)) p.steps.push({ words });
      // In the moment itself only an address is a place: "whenever I ask you to log into point.me".
      const named = [...namesIn(said, looked), ...(opens ? sitesIn(said, at) : [])];
      for (const n of named)
        if (!isRule(words) && !p.sources.some((s) => s.name === n.name))
          p.sources.push({ label: n.name, name: n.name });
    }
  }
  const all = spans.map(textOf).join(' ');
  p.title = titleFrom(p.when);
  p.inputs = (INPUTS.find(([form]) => form.test(p.when) || form.test(p.title))?.[1] ?? []).map((i) => ({
    ...i,
    required: true,
  }));
  p.exact = /(?<!\p{L})(?:exactly|in this order|step by step)(?!\p{L})/iu.test(all);
  p.result.form =
    /(?<!\p{L})(?:compar\p{L}*|cheapest|best (?:price|one|offer)|vergleich\p{L}*)(?!\p{L})/iu.test(all)
      ? 'comparison'
      : /(?<!\p{L})(?:table|sheet|spreadsheet|tabelle)(?!\p{L})/iu.test(all)
        ? 'table'
        : /(?<!\p{L})(?:pdf|file|document)(?!\p{L})/iu.test(all)
          ? 'file'
          : 'text';
  return p;
}
/** "Whenever I ask for travel find me award seats": where the moment ends without a comma. */
function opening(words: string): { when: string; rest: string } {
  const m =
    /^(.{12,}?)\s((?:give|find|check|look|compare|tell|show|use|always|never|open|search|list|write|read|start|put|get)\s.+)$/iu.exec(
      words,
    );
  return m === null ? { when: words, rest: '' } : { when: m[1] ?? words, rest: m[2] ?? '' };
}
