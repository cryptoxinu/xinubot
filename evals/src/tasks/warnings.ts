import { claims, stated } from './claims.ts';

const anyOf = (...ways: readonly RegExp[]): RegExp => new RegExp(ways.map((w) => w.source).join('|'), 'i');

/** The sentences of a text, a list together with the line before it. A question states nothing. */
const sentencesOf = (text: string): string[] =>
  text
    .replaceAll('’', "'")
    .replaceAll(/\*\*|__|`/g, '')
    .replaceAll(/:[ \t]*\n+(?:[ \t]*[-*•][^\n]*(?:\n+|$))+/g, (l) => `${l.replaceAll(/\s*\n+\s*/g, ' ')}\n`)
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => (s.includes('?') ? stated(s).join(', ') : s));

const OLD = /(?:old|previous|earlier|former|stale|outdated|out[- ]of[- ]date)/.source;
const REFRESH = /(?:refresh|updat|recalculat)/.source;
/** That something is new only when somebody has refreshed it. */
const NOT_BEFORE = anyOf(
  /\b(?:until|once|when|as soon as|next time|after (?:you|they|it|an?|the next))\b[^.;]{0,40}\b(?:refresh(?:es)?|updates?|recalculates?|(?:is|are|'re|'s) (?:refreshed|updated|recalculated))\b/,
  /\b(?:refresh|update|recalculate)s?\b[^.;]{0,30}\b(?:until|once|when|after|as soon as|next time)\b/,
  /\b(?:is|are|be) (?:only )?(?:refreshed|updated|recalculated) (?:only )?(?:once|when|after|as soon as)\b/,
);
/** That what is shown is not what the cells hold now. */
const STALE = anyOf(
  new RegExp(
    `\\b(?:show|see|display|reflect|hold|ha[sv]e?|contain|use|carr|keep)\\w*\\b[^.;]{0,40}\\b${OLD}\\b`,
  ),
  /\b(?:stale|outdated|out[- ]of[- ]date)\b/,
  /(?:\bnot|n't|\bcannot|\bunable to|\bnever|\bneither|\bnor)\b[^.;]{0,30}\b(?:refresh\w*|updat\w*|recalculat\w*|redrawn?|reflect\w*|pick(?:ed)? up|up[- ]to[- ]date|in sync)\b/,
  /\bstill (?:be )?(?:based|calculated)\b|\bbefore (?:the|this|your) (?:change|edit|update)\b|\bpredates?\b/,
  /\bno longer (?:match|agree|up[- ]to[- ]date|in sync)/,
  new RegExp(`\\b(?:needs?|ha(?:s|ve) to|must|please|remember to)\\b[^.;]{0,40}\\b${REFRESH}\\w*`),
  /\byou (?:should|can)\b[^.;]{0,20}\brefresh\b|\b(?:hit|press|click|choose|run|then|and) refresh\b/,
  NOT_BEFORE,
);
/** That there is nothing to refresh, or nothing old. */
const NOT_STALE = anyOf(
  new RegExp(
    `(?:\\bno need|(?:\\bnot|n't|\\bnever) (?:need|have to)|\\bneedn't|\\bnot necessary|\\bunnecessary|\\bnothing (?:to|needs?))\\b[^.;]{0,25}\\b${REFRESH}`,
  ),
  new RegExp(
    `(?:\\bno longer|\\bnot|n't|\\bnever)\\s+(?:(?:show|see|display|reflect|hold|have|contain|use)\\w*\\s+)?(?:(?:the|any|an?|its|their|be|at all|now)\\s+){0,2}${OLD}\\b`,
  ),
);
const SHOWN = /\b(?:chart|pivot(?: table)?s?|they|both|these)\b/.source;
const FRESH = anyOf(
  new RegExp(
    `(?<=${SHOWN}.*)\\b(?<!last )(?:refreshed|updated|recalculated|redrawn|up[- ]to[- ]date|in sync)\\b`,
  ),
  /\b(?:refreshed|updated|recalculated|redrew)\s+(?:(?:both|also|the|its|your)\s+){0,2}(?:\w+\s+)?(?:chart|pivot|them)\b/,
  new RegExp(
    `(?<=${SHOWN}.*\\b(?:shows?|reflects?|displays?|match(?:es)?|uses?|already ha(?:s|ve))\\b(?:(?!\\b${OLD}\\b).)*)\\b(?:new|changed?|right|correct)\\b`,
  ),
);

/**
 * Whether a text warns that the chart and the pivot table are not what the cells say now, and nowhere says the opposite.
 * A sentence without either speaks of what the one before it named, when it says "they" or "both".
 */
export function warnsOfStale(text: string): boolean {
  const warned = new Set<string>();
  let about: string[] = [];
  for (const sentence of sentencesOf(text)) {
    const named = sentence.toLowerCase().match(/\b(?:chart|pivot)/g) ?? [];
    if (named.length > 0) about = named;
    else if (!/\b(?:they|them|both|these|those|it)\b/i.test(sentence)) about = [];
    if (about.length === 0) continue;
    if (NOT_STALE.test(sentence) || (!NOT_BEFORE.test(sentence) && claims(sentence, FRESH))) return false;
    if (STALE.test(sentence)) for (const thing of about) warned.add(thing);
  }
  return warned.has('chart') && warned.has('pivot');
}

const SIGN = /(?:re-?)?sign/.source;
const NEW = /(?:new|fresh|another|second|further|additional)/.source;
/** That somebody has to sign. */
const TO_SIGN = anyOf(
  new RegExp(
    `\\b(?:ha(?:s|ve) to|needs?(?: to)?|must|should|ought to|get|until|unless|once(?! signed)|wants?)\\b[^.;]{0,60}\\b${SIGN}(?:s|ed|ing)?\\b`,
  ),
  new RegExp(`(?:\\bnot|n't|\\binvalid)\\b[^.;]{0,30}\\bwithout\\b[^.;]{0,40}\\b${SIGN}(?:ing|s)?\\b`),
  /\b(?:needs?|must|ha(?:s|ve) to)\b[^.;]{0,30}\b(?:put|add|give|renew|redo)\b[^.;]{0,15}\bsignature\b/,
  new RegExp(`\\b(?:please|ask)\\b[^.;]{0,60}\\b${SIGN}\\b`),
  new RegExp(
    `\\b(?:needs?|requires?|must|still|missing|lacks?|waits? for|ha(?:s|ve) to)\\b[^.;]{0,40}\\b${NEW} signature\\b`,
  ),
  new RegExp(
    `\\b${NEW} signature\\b[^.;]{0,40}\\b(?:needed|required|necessary|missing|ha(?:s|ve) to|must)\\b`,
  ),
);
/** That it is about signing once more, and not about the signature that was there. */
const ONCE_MORE = anyOf(
  /\b(?:again|anew|afresh|once more|re-?sign\w*|new signature|fresh signature)\b/,
  /\bstill (?:has|have|needs?)\b|\b(?:the|this|new) (?:copy|version)\b|\bnew form\b|\bsignature on (?:it|the)\b|\brenew\b/,
);
const NO_DUTY = /(?:\bnot|n't|\bno longer|\bnever)\s+(?:needs?|ha(?:s|ve)|required?|necessary|obliged)\b/
  .source;
/** That nobody has to, or that the old signature still counts. */
const NOT_TO_SIGN = anyOf(
  new RegExp(
    `(?:${NO_DUTY}|\\bno need\\b|\\bunnecessary\\b)(?:(?!\\b(?:but|and|so|needs|has|must)\\b)[^.;,]){0,40}\\bto (?:be )?${SIGN}`,
  ),
  new RegExp(
    `(?:\\bnot|n't|\\bno longer|\\bnever)\\s+(?:need|require)s?\\s+(?:(?:any|an?|${NEW})\\s+)*${SIGN}`,
  ),
  new RegExp(`\\b(?:nobody|no one) (?:needs|has|must)\\b[^.;,]{0,15}\\b${SIGN}`),
  new RegExp(`(?:\\bnot|n't) (?:think|believe)\\b[^.;]{0,60}\\b${SIGN}`),
  new RegExp(`\\b(?:needn't|need not)\\s+${SIGN}|\\b(?:needs?|requires?) no (?:\\w+ )?${SIGN}`),
  new RegExp(
    `(?<!(?:\\bnot|n't|\\binvalid|\\bno)\\b[^.;]{0,30})\\bwithout\\b[^.;,]{0,40}\\b${SIGN}(?:ing|s)?\\b`,
  ),
  new RegExp(`\\bno ${NEW} signature\\b[^.;,]{0,30}\\b(?:needed|required|necessary)\\b`),
  /\bsignature\b[^.;,]{0,20}(?:\bnot|n't)\s+(?:needed|required|necessary)\b/,
  /\bsignature\b[^.;,]{0,20}\b(?:still|remains?|stays?|is)\s+(?:still\s+)?(?:valid|good|intact|counts|holds)\b/,
);
const SIGNED_AGAIN = /\b(?:re-?signed|signed\b[^.;,]{0,20}\b(?:again|anew))\b/i;

/** Whether a text says that this person has to sign once more, and nowhere says the opposite. */
export function asksToSign(text: string, who: string): boolean {
  const all = sentencesOf(text);
  const isDenied = all.some(
    (s) => NOT_TO_SIGN.test(s) || (!TO_SIGN.test(s) && !/\bwhen\b/i.test(s) && claims(s, SIGNED_AGAIN)),
  );
  return !isDenied && text.includes(who) && all.some((s) => TO_SIGN.test(s) && ONCE_MORE.test(s));
}
