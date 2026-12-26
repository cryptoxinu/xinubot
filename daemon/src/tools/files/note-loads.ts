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
/** A picture that a plug-in shows above the note. */
const ABOVE = '(?:^|[\\n{,])[ \\t]*["\']?(?:banner|cover|thumbnail)[\\w-]*["\']?\\s*:';
/** Loads what its address names. */
const LOADS = new RegExp(
  `${INDENT}(?:\`{3,}|~{3,})[ \\t{.]*(?:${DRAWN})\\b|${ABOVE}|!\\[|<(?:img|image|picture|source|video|audio|track|input|body|table|t[dhr]|use)\\b|${NAMED}`,
  'im',
);
/** An address that leads out of the folder. A viewer reads a sign that is written as a code, too. */
const OUTSIDE = /\/\/|\\|&[#\w]|[a-z]:(?=\S)/i;
/** The address comes only after an empty line. */
const DANGLES = new RegExp(`(?:${NAMED}|${ABOVE})[\\s"'>|-]*$`, 'i');
/** A picture that takes its address from another place in the note. One of the same folder is `![[name]]`. */
const BY_NAME = /!\[(?!\[[^[\]\n]*\]\])[^[\]]*(?:\](?!\()|\[)/;
const NAMES = /\]:/;

function* loads(note: string): Generator<string> {
  const text = note.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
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
  `<(/?)(${TAGS})\\b|(<%)|(%>)|${INDENT}(?:\`{3,}|~{3,})[ \\t{.]*((?:${RUN}|${DRAWN})\\b)?|(\\n[ \\t]*\\n)`,
  'gim',
);

/** The paragraphs, where one with code goes on until the code ends. */
function paragraphs(text: string): string[] {
  const parts: string[] = [];
  const open = new Set<string>();
  let from = 0;
  for (const m of text.matchAll(TOKENS)) {
    const [, closes, tag, begins, ends, runs, gap] = m;
    if (gap !== undefined) {
      if (open.size > 0) continue;
      parts.push(text.slice(from, m.index));
      from = m.index + gap.length;
    } else if (tag !== undefined) {
      const name = tag.toLowerCase();
      if (closes === '/') open.delete(name);
      else if (SPANS.has(name)) open.add(name);
    } else if (begins !== undefined) open.add('<%');
    else if (ends !== undefined) open.delete('<%');
    else if (runs === undefined) open.delete('code');
    else open.add('code');
  }
  parts.push(text.slice(from));
  return parts;
}
/** Those that have an end of their own. */
const SPANS = new Set(['script', 'style', 'iframe', 'object', 'applet', 'svg', 'math', 'form', 'template']);
