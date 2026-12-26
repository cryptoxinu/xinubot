import { ASKING, DO, METHOD, STARTS_DO, WANTING } from '../route/cues.ts';
import { spokenPlainly } from '../route/spoken.ts';
import type { InputType, Span } from '../schema/types.ts';
import { clauses, isRule, openerOf, sitesSaid } from './evidence.ts';
import type { Proposal } from './proposal.ts';
import { titleFrom } from './proposal.ts';
import type { Said } from './said.ts';

/** Words with a capital that are no names of places to look. */
const NO_PLACE = new Set(
  `i i'm i'd i'll i've monday tuesday wednesday thursday friday saturday sunday january february march april may june july
  august september october november december english german french spanish italian dutch euro euros pdf ok gps usd eur gbp
  also then never always only whenever when every if for and but use check look compare give tell find show add put sort
  take read open write list send book teach learn hey hi listen the a an my your this that these those here in at on from to with not no without drop skip plus instead remove forget leave exclude sort please
  prices from ok compare start stop go try once again more any all each both only show`.split(/\s+/),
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
    // The first word of a sentence has its capital from there: "Teach yourself this", "Track my hours".
    const isCommon = NO_PLACE.has(first) || (start === at.start && STARTS_DO.test(first));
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
    for (const clause of clauses(said.find((s) => s.messageId === span.messageId)?.words ?? '', span)) {
      const at = { ...clause, start: clause.start + openerOf(textOf(clause)) };
      const words = textOf(at);
      if (!/\p{L}/u.test(words)) continue;
      const plain = spokenPlainly(words);
      const opens = ASKING.test(plain) || WANTING.test(plain);
      let looked = at;
      if (p.when === '' && opens) {
        const parted = opening(words);
        looked = { ...at, start: at.end - parted.rest.length };
        p.when = parted.when;
        if (parted.rest !== '') p.steps.push({ words: parted.rest });
      } else if (p.when === '' && OF_A_MATTER.test(words)) p.when = words;
      else if (isRule(words)) p.rules.push({ words });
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
/** "For my expenses, ...": the moment is not said, and what it is for is. */
const OF_A_MATTER =
  /^(?:for|with|on) (?:my|our|the|a|an|any|every|each|all) [\p{L}\p{N}'’-]+(?: [\p{L}\p{N}'’-]+){0,3}$/iu;
/** "Whenever I ask for travel find me award seats": where the moment ends without a comma. */
function opening(words: string): { when: string; rest: string } {
  const m =
    /^(.{12,}?(?<!\sto))\s((?:give|find|check|look|compare|tell|show|use|always|never|open|search|list|write|read|start|put|get)\s.+)$/iu.exec(
      words,
    );
  return m === null ? { when: words, rest: '' } : { when: m[1] ?? words, rest: m[2] ?? '' };
}
