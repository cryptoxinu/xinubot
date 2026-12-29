import { short } from '../answer.ts';
import type { DiffLine, TextChange } from '../edits.ts';
import type { OwnersWord } from '../signed.ts';
import { DocFault, broken, needsApp, wrong } from '../limits.ts';
import { Unsigned } from '../unsign/unsign.ts';
import {
  type ChangedSpan,
  Parts,
  type Span,
  attribute,
  bytesOf,
  escaped,
  plain,
  replaceParts,
  utf8,
  writeSpans,
} from './zip.ts';

/** One letter of a text with the bytes that write it. `node`: the text element that it stands in. */
export interface Letter {
  char: string;
  node: Node;
  from: number;
  to: number;
}
export interface Node {
  /** Where the sign that ends its tag stands, for an attribute that has to go in. */
  tagEnd: number;
  keepsSpaces: boolean;
  /** How its run looks, as the file writes it. */
  look: string;
}
export interface Paragraph {
  part: string;
  /** Where its element begins and ends. */
  from: number;
  to: number;
  /** Its cell, in a table that lies in no other one. */
  cell?: { table: number; row: number; column: number };
  /** As `doc.read` names it: `p3`, `t1r2`, `header1`, `slide 2`. */
  at: string;
  letters: Letter[];
  isHeading: boolean;
  /** Why nothing in some of its text may be changed, by the letter where such a text begins and ends. */
  closed: { from: number; to: number; why: string }[];
  /** What is told of a change of some of its text: `why` stands behind the place. */
  told: { from: number; to: number; why: string }[];
  /** The letters before which the range of a comment begins or ends. */
  edges: number[];
  /** The older form of a text box, which repeats what stands in the newer one. */
  isTwin: boolean;
}

const TAG = /<(\/?)(?:([\w.-]+):)?([\w.-]+)((?:\s+[\w.:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
const PIECE = /&[^;<&]{1,10};|[\xc0-\xff][\x80-\xbf]+|[^]/g;
const LOCKED = 'stands in a field that its author has locked against typing in Word';
const LINKED = 'is a link. Only its words are new: it leads where it has led before';
/** The looks of a run without what nobody sees: its language, and the marks of a spelling check. */
const lookOf = (properties: string): string =>
  properties
    .replaceAll(
      /<(?:\w+:)?(?:lang|noProof)(?=[\s/>])[^>]*>|\s(?:lang|altLang|dirty|err|smtClean|noProof)="[^"]*"/g,
      '',
    )
    .trim();
const isOff = (v: string | undefined): boolean => v === '0' || v === 'false' || v === 'off';

/** Fields whose result somebody types. The app works out the result of every other one again. */
const TYPED_FIELDS = /^\s*(?:FORMTEXT|HYPERLINK)\b/i;
const LINK_FIELD = /^\s*HYPERLINK\b/i;
const WORKED_OUT = 'the app works this text out itself (a field), and would write over the change';
const BOUND = 'the text comes from data in the file (a bound field), and the app would put the old one back';

type Open = Paragraph & {
  /** Something beside letters that makes it more than an empty line. */
  hasMore: boolean;
};
/** What the scan of one text part gives. */
interface Flow {
  paragraphs: Paragraph[];
  hasContents: boolean;
  hasSums: boolean;
}

/**
 * The paragraphs of one part with every letter at its place. The numbers of the paragraphs are counted as `docx/read.ts`
 * counts them; the check afterwards finds a difference.
 */
function paragraphsOf(
  text: string,
  {
    part,
    name,
    isSlide,
    headings,
  }: { part: string; name: string; isSlide: boolean; headings: ReadonlySet<string> },
): Flow {
  if (text.includes('<!'))
    throw new DocFault('unsupported', 'the file is written in a form that is not changed here, only read');
  const flow: Flow = { paragraphs: [], hasContents: false, hasSums: false };
  const open: Open[] = [];
  const tables: { number: number; rows: number; cells: number }[] = [];
  const fields: { instruction: string; isResult: boolean }[] = [];
  /** The instructions of the simple fields that are open. */
  const simple: string[] = [];
  const bound: boolean[] = [];
  const locked: boolean[] = [];
  let [numbered, tableCount, fallback, deleted, properties] = [0, 0, 0, 0, 0];
  let own: string | null = null;
  /** The look of the run that stands open, and where the inside of its properties begins. */
  let look = '';
  let looks: { attributes: string; from: number } | null = null;
  let main: { prefix: string | undefined } | undefined;
  TAG.lastIndex = 0;
  for (let m = TAG.exec(text); m !== null; m = TAG.exec(text)) {
    const [, end, prefix, tag = '', attributes = '', empty] = m;
    const isClose = end === '/';
    const isOpen = !isClose;
    const isBoth = empty === '/';
    main ??= { prefix };
    if (tag === 'Fallback') fallback += isClose ? -1 : isBoth ? 0 : 1;
    const now = open.at(-1);
    // In a slide the texts are in the names of drawings, and the boxes around them in those of slides.
    if (isSlide ? prefix !== 'a' : prefix !== main.prefix) continue;
    const value = (): string | undefined => attribute(attributes, '(?:\\w+:)?val');
    const begin = (why: string): void =>
      void now?.closed.push({ from: now.letters.length, to: Infinity, why });
    const finish = (why: string): void => {
      const c = now?.closed.findLast((x) => x.why === why && x.to === Infinity);
      if (c !== undefined && now !== undefined) c.to = now.letters.length;
    };
    const tell = (why: string): void => void now?.told.push({ from: now.letters.length, to: Infinity, why });
    const told = (why: string): void => {
      const c = now?.told.findLast((x) => x.why === why && x.to === Infinity);
      if (c !== undefined && now !== undefined) c.to = now.letters.length;
    };
    switch (tag) {
      case 'p':
        if (isOpen && !isBoth) {
          const [outer] = tables;
          const made: Open = {
            ...{ part, at: '', letters: [], isHeading: false, closed: [], told: [], isTwin: fallback > 0 },
            ...{ from: m.index, to: m.index, edges: [] },
            ...(outer === undefined
              ? {}
              : { cell: { table: outer.number, row: outer.rows, column: outer.cells } }),
            hasMore: false,
          };
          open.push(made);
          if (fields.some((f) => f.isResult && !TYPED_FIELDS.test(f.instruction)))
            made.closed.push({ from: 0, to: Infinity, why: WORKED_OUT });
          if (bound.includes(true)) made.closed.push({ from: 0, to: Infinity, why: BOUND });
          if (locked.includes(true)) made.told.push({ from: 0, to: Infinity, why: LOCKED });
        } else if (isClose) {
          const done = open.pop();
          if (done === undefined) break;
          done.to = TAG.lastIndex;
          const isSaid = done.hasMore || done.letters.some((l) => l.char.trim() !== '');
          const table = tables[0];
          if (table !== undefined && !isSlide) done.at = `t${table.number}r${table.rows + 1}`;
          else if (isSlide || name.length > 2) done.at = name;
          else {
            if (isSaid && !done.isTwin && own !== '-') numbered++;
            done.at = own ?? `${name}${numbered}`;
          }
          flow.paragraphs.push(done);
        }
        break;
      case 'pStyle':
        if (now !== undefined && headings.has(value() ?? '')) now.isHeading = true;
        break;
      case 'outlineLvl':
        // Level 9 is that of the body.
        if (now !== undefined && Number(value() ?? 9) < 9) now.isHeading = true;
        break;
      case 'tbl':
        if (isClose) tables.pop();
        else tables.push({ number: tables.length === 0 ? ++tableCount : 0, rows: 0, cells: 0 });
        break;
      case 'tr':
      case 'tc': {
        const table = tables.at(-1);
        if (!isClose || table === undefined) break;
        if (tag === 'tc') table.cells++;
        else [table.rows, table.cells] = [table.rows + 1, 0];
        break;
      }
      case 'footnote':
      case 'endnote': {
        const type = attribute(attributes, '(?:\\w+:)?type');
        const id = attribute(attributes, '(?:\\w+:)?id') ?? '';
        own = isClose
          ? null
          : type === undefined || type === 'normal'
            ? `${tag === 'footnote' ? 'fn' : 'en'}${id}`
            : '-';
        break;
      }
      case 'del':
      case 'moveFrom':
        if (!isBoth && properties === 0) deleted += isClose ? -1 : 1;
        break;
      case 'commentRangeStart':
      case 'commentRangeEnd':
        if (isOpen) now?.edges.push(now.letters.length);
        break;
      case 'pPr':
      case 'rPr':
      case 'trPr':
        // Those of a run, and no others: a paragraph has some for its mark as well.
        if (tag === 'rPr' && properties === (isClose ? 1 : 0)) {
          if (isBoth) look = lookOf(attributes);
          else if (isOpen) looks = { attributes, from: TAG.lastIndex };
          else if (looks !== null) look = lookOf(looks.attributes + text.slice(looks.from, m.index));
        }
        if (!isBoth) properties += isClose ? -1 : 1;
        break;
      case 'sdt':
        if (isClose) {
          if (bound.pop() === true) finish(BOUND);
          if (locked.pop() === true) told(LOCKED);
        } else {
          bound.push(false);
          locked.push(false);
        }
        break;
      case 'lock':
        if (locked.length > 0 && /contentLocked$/i.test(value() ?? '')) {
          locked[locked.length - 1] = true;
          tell(LOCKED);
        }
        break;
      case 'hyperlink':
        if (isClose) told(LINKED);
        else if (!isBoth) tell(LINKED);
        break;
      case 'hlinkClick':
        if (isOpen) tell(LINKED);
        break;
      case 'r':
        if (isOpen) look = '';
        if (isClose && isSlide) told(LINKED);
        break;
      case 'dataBinding':
        if (bound.length > 0) {
          bound[bound.length - 1] = true;
          begin(BOUND);
        }
        break;
      case 'fldSimple':
        if (isClose) {
          const done = simple.pop() ?? '';
          if (LINK_FIELD.test(done)) told(LINKED);
          if (!TYPED_FIELDS.test(done)) finish(WORKED_OUT);
        } else {
          const instruction = plain(attribute(attributes, '(?:\\w+:)?instr') ?? '');
          note(flow, instruction);
          if (isBoth) break;
          simple.push(instruction);
          if (!TYPED_FIELDS.test(instruction)) begin(WORKED_OUT);
          else if (LINK_FIELD.test(instruction)) tell(LINKED);
        }
        break;
      case 'fld':
        if (isSlide) {
          if (isClose) finish(WORKED_OUT);
          else if (!isBoth) begin(WORKED_OUT);
        }
        break;
      case 'instrText':
        if (isOpen && !isBoth) {
          const f = fields.at(-1);
          const to = text.indexOf('<', TAG.lastIndex);
          if (f !== undefined) f.instruction += plain(text.slice(TAG.lastIndex, to));
        }
        break;
      case 'fldChar': {
        const type = attribute(attributes, '(?:\\w+:)?fldCharType');
        const f = fields.at(-1);
        if (type === 'begin') fields.push({ instruction: '', isResult: false });
        else if (type === 'separate' && f !== undefined) {
          f.isResult = true;
          note(flow, f.instruction);
          if (!TYPED_FIELDS.test(f.instruction)) begin(WORKED_OUT);
          else if (LINK_FIELD.test(f.instruction)) tell(LINKED);
        } else if (type === 'end') {
          const done = fields.pop();
          if (done !== undefined && LINK_FIELD.test(done.instruction)) told(LINKED);
          if (done !== undefined && !TYPED_FIELDS.test(done.instruction)) finish(WORKED_OUT);
        }
        break;
      }
      case 'tab':
      case 'br':
      case 'cr':
      case 'sym':
      case 'noBreakHyphen':
      case 'footnoteReference':
      case 'endnoteReference':
      case 'checkBox': {
        if (now === undefined || isClose || properties > 0) break;
        if (tag !== 'tab' && tag !== 'br' && tag !== 'cr') now.hasMore = true;
        const node = { tagEnd: -1, keepsSpaces: true, look };
        const char = tag === 'tab' ? '\t' : tag === 'br' || tag === 'cr' ? '\n' : '\ufffc';
        now.letters.push({ char, node, from: -1, to: -1 });
        break;
      }
      case 'delText':
        if (now !== undefined && isOpen) now.hasMore = true;
        break;
      case 't': {
        if (now === undefined || isClose || isBoth) break;
        const from = TAG.lastIndex;
        const to = text.indexOf('<', from);
        if (to < 0) throw broken('a text has no end');
        if (deleted > 0) {
          now.hasMore = true;
          break;
        }
        const node = {
          tagEnd: from - 1,
          look,
          keepsSpaces: isSlide || /xml:space\s*=\s*["']preserve["']/.test(attributes),
        };
        let at = from;
        for (const piece of text.slice(from, to).match(PIECE) ?? []) {
          for (const char of plain(utf8(piece)).split(''))
            now.letters.push({ char, node, from: at, to: at + piece.length });
          at += piece.length;
        }
        break;
      }
      default:
    }
  }
  return flow;
}
function note(flow: Flow, instruction: string): void {
  if (/^\s*TOC\b/i.test(instruction)) flow.hasContents = true;
  if (/^\s*=/.test(instruction)) flow.hasSums = true;
}

/** A blank that does not break looks like any other to whoever quotes a text. */
const seen = (text: string): string => text.replaceAll(/[\u00a0\u202f]/g, ' ');
export const textOf = (p: Paragraph): string => p.letters.map((l) => l.char).join('');

interface Match {
  paragraph: Paragraph;
  from: number;
  to: number;
  replace: string;
}

/** Each match becomes one new text in the first run that it touches; what stood in the other runs goes. */
function spansOf(matches: readonly Match[], isSlide: boolean): Map<string, Span<'text'>[]> {
  const spans = new Map<string, Span<'text'>[]>();
  const spaced = new Set<Node>();
  for (const { paragraph, from, to, replace } of matches) {
    const list = spans.get(paragraph.part) ?? [];
    spans.set(paragraph.part, list);
    const letters = paragraph.letters.slice(from, to);
    let rest = inXml(replace, isSlide);
    for (let i = 0; i < letters.length;) {
      const { node } = letters[i] as Letter;
      let end = i;
      while (letters[end + 1]?.node === node) end++;
      list.push({ from: letters[i]?.from ?? 0, to: letters[end]?.to ?? 0, text: rest, kind: 'text' });
      if (!node.keepsSpaces && !spaced.has(node)) {
        spaced.add(node);
        list.push({ from: node.tagEnd, to: node.tagEnd, text: ' xml:space="preserve"', kind: 'text' });
      }
      rest = '';
      i = end + 1;
    }
  }
  return spans;
}
// eslint-disable-next-line no-control-regex -- signs that no XML can hold
const NO_XML = /[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/;
function inXml(text: string, isSlide: boolean): string {
  if (NO_XML.test(text) || !text.isWellFormed())
    throw wrong('the new text has signs that no document can hold');
  const lines = text.replaceAll('\r\n', '\n');
  if (isSlide) {
    if (lines.includes('\n'))
      throw wrong('a text on a slide is changed within one line. Give the new text without a line break');
    return bytesOf(escaped(lines));
  }
  const between = (tag: string): string => `</w:t><w:${tag}/><w:t xml:space="preserve">`;
  return bytesOf(escaped(lines).replaceAll('\n', between('br')).replaceAll('\t', between('tab')));
}

export interface PatchedText {
  bytes: Buffer;
  manifest: ChangedSpan<'text' | 'signature'>[];
  diff: DiffLine[];
  /** Marks that were given a value and stand nowhere, and marks in the file that nobody gave one. */
  notFound: string[];
  left: string[];
  notUpdated: string[];
  notes: string[];
  /** Signatures that are not in the copy, one line each, with what stood there. */
  takenOut: string[];
}

/**
 * Replaces text in a Word file or a deck, also where it runs over several pieces, and touches nothing else but a signature
 * that speaks for the old text (rule 25 and R-548).
 */
export function patchText(
  bytes: Buffer,
  change: TextChange,
  o: { isUntracked: boolean; onSigned?: OwnersWord; signs?: true },
): PatchedText {
  const parts = new Parts(bytes);
  const unsigned = new Unsigned(parts, o.onSigned, o.signs);
  const main = parts.links('').find((l) => l.type === 'officeDocument')?.part;
  if (main === undefined) throw broken('it is no Office file');
  const isSlide = /<(?:[\w.-]+:)?presentation[\s>]/.test(parts.text(main));
  const flows = isSlide ? slidesOf(parts, main) : wordOf(parts, main, o.isUntracked);
  const paragraphs = flows.flatMap((f) => f.flow.paragraphs);
  const { matches, ...told } =
    'fill' in change ? marksIn(paragraphs, change.fill) : editsIn(paragraphs, change.edits);

  const next = new Map<string, Buffer>();
  const manifest: PatchedText['manifest'] = [];
  const changed = spansOf([...matches, ...twinsOf(paragraphs, matches)], isSlide);
  for (const part of new Set([...changed.keys(), ...unsigned.touched])) {
    const made = writeSpans(part, parts.text(part), unsigned.spans(part, changed.get(part) ?? []));
    next.set(part, made.bytes);
    manifest.push(...made.manifest);
  }
  const touched = new Set(matches.map((m) => m.paragraph));
  const has = (of: 'hasContents' | 'hasSums'): boolean => flows.some((f) => f.flow[of]);
  const made = replaceParts(parts.zip, next, unsigned.parts);
  const { notes, takenOut } = unsigned.done(made);
  return {
    ...{ bytes: made, manifest, takenOut, ...told },
    diff: [...touched].map((p) => lineOf(p, matches)),
    notes: [
      ...notes,
      ...new Set(matches.flatMap((m) => [...notesOf(m), ...('edits' in change ? looksOf(m) : [])])),
    ].slice(0, MOST_NOTES),
    notUpdated: [
      ...(has('hasContents') && [...touched].some((p) => p.isHeading) ? ['the table of contents'] : []),
      ...(has('hasSums') && [...touched].some((p) => p.at.startsWith('t'))
        ? ['sums in tables that Word works out']
        : []),
    ],
  };
}

const MOST_NOTES = 20;
const notesOf = ({ paragraph: p, from, to }: Match): string[] =>
  p.told.filter((c) => from < c.to && to > c.from).map(({ why }) => `The text in ${p.at} ${why}.`);

/** What is told where the old words had more than one look, as the new ones get that of the first. */
function looksOf({ paragraph: p, from, to, replace }: Match): string[] {
  const looks = new Set(
    p.letters.slice(from, to).flatMap((l) => (l.char.trim() === '' ? [] : [l.node.look])),
  );
  return looks.size < 2 || replace.trim() === ''
    ? []
    : [`The new words in ${p.at} all look as the first of the old ones did, which had more than one look.`];
}

function lineOf(p: Paragraph, matches: readonly Match[]): DiffLine {
  const before = textOf(p);
  let after = before;
  for (const m of matches.filter((x) => x.paragraph === p).sort((a, b) => b.from - a.from))
    after = after.slice(0, m.from) + m.replace + after.slice(m.to);
  return { sheet: '', ref: p.at, before: short(before, 400), after: short(after, 400) };
}

export interface PartFlow {
  part: string;
  flow: Flow;
}
function wordOf(parts: Parts, main: string, isUntracked: boolean): PartFlow[] {
  const links = parts.links(main).filter((l) => parts.names.includes(l.part));
  const settings = links.find((l) => l.type === 'settings');
  const text = settings === undefined ? '' : parts.text(settings.part);
  const said = (tag: string, name: string): string | undefined => {
    const m = new RegExp(`<(?:\\w+:)?${tag}(?=[\\s/>])([^>]*)>`).exec(text);
    return m === null ? undefined : (attribute(m[1] ?? '', `(?:\\w+:)?${name}`) ?? 'on');
  };
  const enforced = said('documentProtection', 'enforcement');
  if (enforced !== undefined && enforced !== 'on' && !isOff(enforced))
    throw needsApp('the document is protected against changes, and only the owner can lift that in Word');
  const tracks = said('trackRevisions', 'val');
  if (tracks !== undefined && !isOff(tracks) && !isUntracked)
    throw needsApp(
      'the document records its changes, and a change from here would not be marked. Ask the owner; if they agree to a change without a mark, call again with untracked: true',
    );
  return textFlows(parts, main);
}
/** Every paragraph of a Word file, by the part that it stands in. */
export function textFlows(parts: Parts, main: string): PartFlow[] {
  const links = parts.links(main).filter((l) => parts.names.includes(l.part));
  const headings = headingsIn(parts, links.find((l) => l.type === 'styles')?.part);
  const flowOf = (part: string, name: string): PartFlow => ({
    part,
    flow: paragraphsOf(parts.text(part), { part, name, isSlide: false, headings }),
  });
  const of = (type: string, name: string): PartFlow[] =>
    links
      .filter((l) => l.type === type)
      .map((l, i) => flowOf(l.part, name.length > 2 ? `${name}${i + 1}` : name));
  return [
    flowOf(main, 'p'),
    ...[
      ...of('footnotes', 'fn'),
      ...of('endnotes', 'en'),
      ...of('header', 'header'),
      ...of('footer', 'footer'),
    ],
  ];
}

/** The ids of the styles that make a heading. Each language of Word has its own, and the same names. */
function headingsIn(parts: Parts, part: string | undefined): Set<string> {
  const text = part === undefined ? '' : parts.text(part);
  return new Set(
    [...text.matchAll(/<(?:\w+:)?style\s([^>]*)>([^]*?)<\/(?:\w+:)?style>/g)].flatMap(
      ([, a = '', body = '']) =>
        /<(?:\w+:)?name\s[^>]*val\s*=\s*["'](?:heading \d|title)["']/i.test(body)
          ? [attribute(a, '(?:\\w+:)?styleId') ?? '']
          : [],
    ),
  );
}

export function slidesOf(parts: Parts, main: string): PartFlow[] {
  const links = parts.links(main);
  const order = [...parts.text(main).matchAll(/<(?:\w+:)?sldId\s([^>]*)>/g)].map(([, a = '']) =>
    attribute(a, '\\w+:id'),
  );
  const slides = order.flatMap((id) => links.filter((l) => l.id === id && parts.names.includes(l.part)));
  return slides.flatMap(({ part }, i) => {
    const notes = parts.links(part).find((l) => l.type === 'notesSlide' && parts.names.includes(l.part));
    return [part, ...(notes === undefined ? [] : [notes.part])].map((p) => ({
      part: p,
      flow: paragraphsOf(parts.text(p), {
        ...{ part: p, name: `slide ${i + 1}`, isSlide: true, headings: new Set() },
      }),
    }));
  });
}

const IN_WORD = /^[\p{L}\p{M}\p{N}\ud800-\udfff]{2}$/u;
/** Whether this place lies within a word or a figure, as in `1,200.50`. */
const isWithin = (text: string, at: number): boolean =>
  /^[\ud800-\udbff][\udc00-\udfff]$/.test(text.slice(at - 1, at + 1)) ||
  IN_WORD.test(text.slice(at - 1, at + 1)) ||
  /^\d[.,:'\u2019/]\d/.test(text.slice(at - 1, at + 2)) ||
  (at > 1 && /^\d[.,:'\u2019/]\d/.test(text.slice(at - 2, at + 1)));
/**
 * The words of a change that are new, without those around them that stay. Whoever asks quotes more than changes, and each
 * of the words that stay keeps its looks, its link and its comment.
 */
function core(m: Match): Match {
  const { paragraph, from, to, replace } = m;
  const [was, now] = [seen(textOf(paragraph).slice(from, to)), seen(replace)];
  const isEdge = (first: number, last: number): boolean => !isWithin(was, first) && !isWithin(now, last);
  let [head, tail] = [0, 0];
  const most = Math.min(was.length, now.length);
  while (head < most && was[head] === now[head]) head++;
  while (head > 0 && !isEdge(head, head)) head--;
  while (tail < most - head && was.at(-1 - tail) === now.at(-1 - tail)) tail++;
  while (tail > 0 && !isEdge(was.length - tail, now.length - tail)) tail--;
  const cut = { from: from + head, to: to - tail, replace: replace.slice(head, replace.length - tail) };
  if (cut.from < cut.to || cut.replace === '') return { ...m, ...cut };
  // Words that are only added are written into the place of the letter before them, or of the one behind them.
  const letter = (at: number): string | null => {
    const l = at < from || at >= to ? undefined : paragraph.letters[at];
    const isClosed = paragraph.closed.some((c) => c.from <= at && at < c.to);
    return l === undefined || l.from < 0 || isClosed || isPaired(l.char) ? null : l.char;
  };
  const [before, behind] = [letter(cut.from - 1), letter(cut.to)];
  if (before !== null) return { ...m, from: cut.from - 1, to: cut.to, replace: before + cut.replace };
  if (behind !== null) return { ...m, from: cut.from, to: cut.to + 1, replace: cut.replace + behind };
  return m;
}
/** Half of a sign that takes two places. */
const isPaired = (char: string): boolean => /[\ud800-\udfff]/.test(char);

/** Looks whether a match may be changed. */
function checked(m: Match): Match {
  const { paragraph: p, from, to } = m;
  const over = p.told.some(
    (c) => c.why === LINKED && c.from < c.to && from < c.to && to > c.from && (from < c.from || to > c.to),
  )
    ? 'a link'
    : p.edges.some((e) => from < e && e < to)
      ? 'the words that a comment is about'
      : null;
  if (over !== null)
    throw wrong(
      `"${short(textOf(p).slice(from, to), 60)}" in ${p.at} goes over the edge of ${over}. Give a smaller piece: the words on one side of that edge, and those on the other as a change of their own`,
    );
  for (const c of p.closed)
    if (from < c.to && to > c.from)
      throw needsApp(`"${short(textOf(p).slice(from, to), 60)}" in ${p.at}: ${c.why}`);
  if (p.letters.slice(from, to).some((l) => l.from < 0))
    throw wrong(
      `"${short(textOf(p).slice(from, to), 60)}" goes over a tab, a line break or a sign that is no text. Give a piece on one side of it`,
    );
  return m;
}

type Found = Pick<PatchedText, 'notFound' | 'left'> & { matches: Match[] };
function editsIn(
  all: readonly Paragraph[],
  edits: readonly { find: string; replace: string; in?: string }[],
): Found {
  const matches: Match[] = [];
  for (const { find, replace, in: place } of edits) {
    const where = all.filter((p) => !p.isTwin && (place === undefined || p.at === place));
    if (where.length === 0 && place !== undefined)
      throw new DocFault(
        'not_found',
        `there is no place "${place}". Take one from doc.read, as p3, t1r2 or slide 2`,
      );
    const sought = seen(find);
    const hits: Match[] = [];
    for (const paragraph of where) {
      const text = seen(textOf(paragraph));
      for (let at = text.indexOf(sought); at >= 0; at = text.indexOf(sought, at + 1))
        hits.push({ paragraph, from: at, to: at + find.length, replace });
    }
    const said = `"${short(find, 80)}"${place === undefined ? '' : ` in ${place}`}`;
    const [hit] = hits;
    if (hit === undefined)
      throw new DocFault(
        'not_found',
        `${said} does not stand in the document in one paragraph. Take the words from doc.read, without its marks such as [+ +]`,
      );
    if (hits.length > 1)
      throw wrong(
        `${said} stands there ${hits.length} times: ${[...new Set(hits.map((h) => h.paragraph.at))].slice(0, 8).join(', ')}. Give more of the words around it, or "in" with one of these places`,
      );
    if (matches.some((m) => m.paragraph === hit.paragraph && m.from < hit.to && hit.from < m.to))
      throw wrong(`${said} overlaps with another change of this call`);
    matches.push(hit);
  }
  return { matches: matches.map((m) => checked(core(m))), notFound: [], left: [] };
}

const MARK = /\{\{\s*([^{}]{1,200}?)\s*\}\}/g;
const nameOf = (name: string): string => seen(name).trim().toLowerCase();
function marksIn(all: readonly Paragraph[], fill: Readonly<Record<string, string>>): Found {
  const values = new Map<string, string>();
  for (const [name, value] of Object.entries(fill)) {
    const key = nameOf(name);
    if ((values.get(key) ?? value) !== value)
      throw wrong(
        `"${short(name.trim(), 80)}" is given twice with different values. Large and small letters are the same in the name of a mark. Give one value, or change one of the marks in the document first`,
      );
    values.set(key, value);
  }
  const matches: Match[] = [];
  const [used, left] = [new Set<string>(), new Set<string>()];
  for (const paragraph of all) {
    if (paragraph.isTwin) continue;
    for (const m of textOf(paragraph).matchAll(MARK)) {
      const name = nameOf(m[1] ?? '');
      const replace = values.get(name);
      if (replace === undefined) {
        left.add(m[1] ?? '');
        continue;
      }
      used.add(name);
      matches.push(checked({ paragraph, from: m.index, to: m.index + m[0].length, replace }));
    }
  }
  if (matches.length === 0)
    throw new DocFault(
      'not_found',
      `none of these marks stands in the document. ${left.size === 0 ? 'It has no mark of the form {{name}}' : `It has: ${[...left].slice(0, 30).join(', ')}`}`,
    );
  return {
    ...{ matches, left: [...left] },
    notFound: Object.keys(fill).filter((name) => !used.has(nameOf(name))),
  };
}

/** The marks of the form `{{name}}` in a Word file, each once, with the text around the first place where it stands. */
export function marksOfWord(bytes: Buffer): { name: string; beside: string }[] {
  const parts = new Parts(bytes);
  const main = parts.links('').find((l) => l.type === 'officeDocument')?.part;
  if (main === undefined) throw broken('it is no Office file');
  const found = new Map<string, { name: string; beside: string }>();
  for (const paragraph of wordOf(parts, main, true).flatMap((f) => f.flow.paragraphs)) {
    if (paragraph.isTwin) continue;
    const text = textOf(paragraph);
    for (const [, name = ''] of text.matchAll(MARK))
      if (!found.has(nameOf(name))) found.set(nameOf(name), { name, beside: short(text.trim(), 120) });
  }
  return [...found.values()];
}

/** A text box stands twice in the file, for new and for old programs. Both get the new text. */
function twinsOf(all: readonly Paragraph[], matches: readonly Match[]): Match[] {
  return matches.flatMap((m) => {
    const text = textOf(m.paragraph);
    return all
      .filter((p) => p.isTwin && p.part === m.paragraph.part && textOf(p) === text)
      .map((paragraph) => checked({ ...m, paragraph }));
  });
}
