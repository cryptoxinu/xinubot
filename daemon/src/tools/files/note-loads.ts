import { gains } from './gains.ts';

/**
 * Whether a note gains something that a viewer loads from outside, or runs, when the note is opened. The paragraph is
 * what is compared, so one that had a picture from the web already asks when it is changed. In doubt it is a gain: how a
 * note is read differs from viewer to viewer. Each note is read once from end to end.
 */
export const gainsLoads = (was: string, is: string): boolean => gains(loads(was), loads(is));

/** Loads or runs by itself, wherever its address leads. */
const TAGS =
  'script|style|iframe|frame|frameset|link|object|embed|applet|portal|base|meta|svg|math|form|template|webview|foreignobject';
/** Languages of a code block that a plug-in runs when it draws the note. */
const RUN = 'dataviewjs|js-engine|datacorejsx?|datacoretsx?|meta-bind-js(?:-view)?|templater|run-[\\w-]+';
/** Languages of a block that a plug-in draws, with what an address in it names. */
const DRAWN =
  'plantuml|puml|vega|leaflet|mapview|kroki|graphviz|dot|d2|embed|auto-embed|cardlink|custom-frames|gallery|img-gallery';
/** What may stand before a block of code: quotes, tabs and the signs and numbers of lists. */
const INDENT = '^(?:[ \\t>*+-]|\\d+[.)])*';
const RUNS = new RegExp(
  [
    `<\\/?(?:${TAGS})\\b`,
    '<%',
    '`\\s*\\$=',
    '@import\\b',
    `${INDENT}(?:\`{3,}|~{3,})[ \\t{.]*(?:${RUN})\\b`,
  ].join('|'),
  'im',
);
/** Runs when it stands in any tag of the note, which may have begun in an earlier paragraph. */
const HANDLER = /[\s"'/]on[a-z]+\s*=/i;
const TAG = /<[a-z]/i;
/** What an address follows: an attribute, a picture in a style, or one in a drawing. A style can write its words as codes. */
const NAMED =
  '\\b(?:src|srcset|poster|background|imagesrcset|data|style)\\s*=|\\b(?:url|image-set)\\s*\\(|\\bimg["\']?\\s*:';
/** The settings of a note, which stand before its text. */
const HEAD = /^---[ \t]*\n[^]*?\n(?:---|\.\.\.)[ \t]*(?:\n|$)/;
/**
 * Names there of a picture that a plug-in shows above the note, and names that are written as codes, on a line of their
 * own, or after a sign of YAML. One setting can point to another, so the address may stand anywhere in there.
 */
const ABOVE =
  /(?:^|[{,])(?:[ \t]|-[ \t])*(?:["']?(?=[\w-]*(?:banner|cover|thumb|image|img|header|icon|avatar|poster|background))[\w-]*["']?\s*:|"(?=[^"\n]*\\)[^"\n]*"\s*:|\?[ \t]|[!&*])/im;
/** Loads what its address names. */
const LOADS = new RegExp(
  `${INDENT}(?:\`{3,}|~{3,})[ \\t{.]*(?:${DRAWN})\\b|!\\[|<(?:img|image|picture|source|video|audio|track|input|body|table|t[dhr]|use)\\b|${NAMED}`,
  'im',
);
/** An address that leads out of the folder. A viewer reads a sign that is written as a code, too. */
const OUTSIDE = /\/\/|\\|&[#\w]|[a-z]:(?=\S)/i;
/** The address comes only after an empty line. */
const DANGLES = new RegExp(`(?:${NAMED})[\\s"']*$`, 'i');
/** A picture that takes its address from another place in the note. One of the same folder is `![[name]]`. */
const BY_NAME = /!\[(?!\[[^[\]\n]*\]\])[^[\]]*(?:\](?!\()|\[)/;
const NAMES = /\]:/;

function* loads(note: string): Generator<string> {
  const text = note.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  const [head = ''] = HEAD.exec(text) ?? [];
  if (ABOVE.test(head) && OUTSIDE.test(head)) yield head.trimEnd();
  const parts = paragraphs(text);
  const hasTag = TAG.test(text);
  const names = (p: string): boolean => NAMES.test(p) && (OUTSIDE.test(p) || /\]:\s*$/.test(p));
  const byName = BY_NAME.test(text) && parts.some(names);
  for (const p of parts)
    if (
      RUNS.test(p) ||
      (hasTag && HANDLER.test(p)) ||
      (LOADS.test(p) && (OUTSIDE.test(p) || DANGLES.test(p))) ||
      (byName && (names(p) || BY_NAME.test(p)))
    )
      yield p.trimEnd();
}

const TOKENS = new RegExp(
  `<(/?)(${TAGS})\\b|(<%)|(%>)|(${INDENT})(\`{3,}|~{3,})(?=([^\\n]*))|(\\n[ \\t]*\\n)`,
  'gim',
);

const DRAWS = new RegExp(`^[ \\t{.]*(?:${RUN}|${DRAWN})\\b`, 'i');
/** What an end must reach: so many signs, and it stands no further in and in no more quotes. */
interface Fence {
  signs: number;
  width: number;
  quotes: number;
}
const widthOf = (before: string): number => before.replaceAll('\t', '    ').length;
const quotesOf = (before: string): number => before.split('>').length;
const fenceOf = (before: string, sign: string): Fence => ({
  signs: sign.length,
  width: widthOf(before),
  quotes: quotesOf(before),
});
/** Both at once: what ends this one ends each of them. */
const both = (a: Fence, b: Fence): Fence => ({
  signs: Math.max(a.signs, b.signs),
  width: Math.min(a.width, b.width),
  quotes: Math.min(a.quotes, b.quotes),
});
/** Whether a viewer ends the code there, too. In doubt it goes on, for then more of the note is looked at as one piece. */
const isEndOf = (open: Fence, by: Fence): boolean =>
  by.signs >= open.signs && by.width <= open.width && by.quotes <= open.quotes;
/** What can end a block at all. */
const isBare = (before: string, rest: string): boolean => rest.trim() === '' && /^[ \t>]*$/.test(before);

/** The paragraphs, where one with code goes on until the code ends. */
function paragraphs(text: string): string[] {
  const parts: string[] = [];
  const open = new Set<string>();
  // By their sign, the drawn blocks that a viewer may still be in: which of the signs before counted, nobody here can say.
  const code = new Map<string, Fence>();
  let from = 0;
  for (const m of text.matchAll(TOKENS)) {
    const [, closes, tag, begins, ends, before = '', sign, rest = '', gap] = m;
    if (gap !== undefined) {
      if (open.size > 0 || code.size > 0) continue;
      parts.push(text.slice(from, m.index));
      from = m.index + gap.length;
    } else if (tag !== undefined) {
      const name = tag.toLowerCase();
      if (closes === '/') open.delete(name);
      else if (SPANS.has(name)) open.add(name);
    } else if (begins !== undefined) open.add('<%');
    else if (ends !== undefined) open.delete('<%');
    else if (sign !== undefined) {
      const [of, fence] = [sign.charAt(0), fenceOf(before, sign)];
      const begun = code.get(of);
      if (DRAWS.test(rest)) code.set(of, begun === undefined ? fence : both(begun, fence));
      else if (begun !== undefined && isBare(before, rest) && isEndOf(begun, fence)) code.delete(of);
    }
  }
  parts.push(text.slice(from));
  return parts;
}
/** Those that have an end of their own. */
const SPANS = new Set(['script', 'style', 'iframe', 'object', 'applet', 'svg', 'math', 'form', 'template']);
