import type { OneCell } from '../edits.ts';
import { isInSpanish } from '../pdf/owners-fields.ts';
import type { Signed, Unclear } from '../signed.ts';
import { slidesOf, textFlows, textOf } from '../patch/text.ts';
import { type Parts, attribute, plain, utf8 } from '../patch/zip.ts';
import { digitalIn } from './digital.ts';
import { signedCells } from './sheets.ts';
import { signedTexts } from './word.ts';

/** A place in a part that goes with a signature: offsets in its bytes. */
export interface Gone {
  from: number;
  to: number;
}
/** Every signature of an Office file, and all that goes from a copy without them (R-548). */
export interface SignedOffice {
  standing: Signed[];
  /** What nobody can judge from here. It stays, and the answer says so. */
  doubts: Unclear[];
  /** Days near a signature that may be others, with their place. They stay as well. */
  left: string[];
  /** Parts that go as a whole. */
  parts: ReadonlySet<string>;
  /** What goes from the parts that stay. */
  spans: ReadonlyMap<string, readonly Gone[]>;
  /** Cells that held one, with what is left of them. */
  cells: OneCell[];
  /** Texts of a Word file that held one, by their place as `doc.read` names it. */
  texts: { at: string; text: string }[];
  /** Why one of them cannot be taken out here. */
  stuck: string | null;
}
/** What a search through the texts of a file gives, before the parts that only they led to are known. */
export interface Found {
  standing: Signed[];
  doubts: Unclear[];
  left: string[];
  spans: Map<string, Gone[]>;
  cells: OneCell[];
  texts: { at: string; text: string }[];
  stuck: string | null;
}

/** The part that holds the text or the list of the sheets, and what kind of file it makes. */
function mainOf(parts: Parts): { main: string; text: string; root: string | undefined } {
  const main = parts.links('').find((l) => l.type === 'officeDocument')?.part ?? '';
  const text = parts.names.includes(main) ? parts.text(main) : '';
  return { main, text, root: /<(?:[\w.-]+:)?(document|workbook|presentation)[\s>]/.exec(text)?.[1] };
}
export function signedOffice(parts: Parts): SignedOffice {
  const { main, text, root } = mainOf(parts);
  const digital = digitalIn(parts);
  const none: Found = {
    ...{ standing: [], doubts: [], left: [], spans: new Map(), cells: [], texts: [], stuck: null },
  };
  const found =
    root === 'document'
      ? signedTexts(parts, textFlows(parts, main), { main, isSpanish: isSpanishIn(text) })
      : root === 'workbook'
        ? signedCells(parts, main)
        : none;
  const spans = new Map([...found.spans].map(([part, all]) => [part, merged(all)]));
  const gone = new Set(digital.parts);
  // The picture of the first page may show one.
  if (digital.standing.length + found.standing.length > 0)
    for (const l of parts.links(''))
      if (l.type === 'thumbnail' && parts.names.includes(l.part)) gone.add(l.part);
  // A picture that nothing shows any more would still be in the file.
  for (const [part, all] of [...spans]) dropLed(parts, part, all, gone, spans);
  withoutWords(parts, gone, spans);
  return { ...found, standing: [...digital.standing, ...found.standing], parts: gone, spans };
}
/** A paragraph has the words of its language long before this. */
const SAMPLE = 400_000;
const isSpanishIn = (text: string): boolean => isInSpanish([utf8(text.slice(0, SAMPLE))]);

/**
 * The names that surely stand somewhere as signatures, by their letters alone. `found`: what the file gave already. A deck
 * is held by nobody for such a text, but no change may write one into it, so its slides are looked through as well.
 */
export function namesIn(parts: Parts, found: SignedOffice): Signed[] {
  const { main, root } = mainOf(parts);
  let { standing } = found;
  if (root === 'presentation') {
    const flows = slidesOf(parts, main);
    const isSpanish = isInSpanish(flows.flatMap((f) => f.flow.paragraphs.map(textOf)));
    ({ standing } = signedTexts(parts, flows, { main, isSpanish }));
  }
  return standing.filter((s) => s.as === 'typed' && s.part === 'signature');
}
/** Those that did not stand at the same place with the same words before. */
export function addedTo(was: readonly Signed[], now: readonly Signed[]): Signed[] {
  const keyOf = ({ spot, name, text }: Signed): string => JSON.stringify([spot ?? name, text]);
  const left = was.map(keyOf);
  return now.filter((s) => {
    const at = left.indexOf(keyOf(s));
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
}

const merged = (all: readonly Gone[]): Gone[] => {
  const out: Gone[] = [];
  for (const g of all.toSorted((a, b) => a.from - b.from || b.to - a.to))
    if (g.from >= (out.at(-1)?.to ?? 0)) out.push(g);
  return out;
};

const RELATION = /<(?:\w+:)?Relationship\s([^>]*?)(?:\/>|>\s*<\/(?:\w+:)?Relationship\s*>)/g;
const USED = /\b[\w.-]+:(?:embed|link|id|pict|dm|lo|qs|cs)\s*=\s*["']([^"']+)["']/g;
export const linksFile = (part: string): string => part.replace(/([^/]*)$/, '_rels/$1.rels');

/** The relations that only the places that go have used, and the parts to which nothing else leads. */
function dropLed(
  parts: Parts,
  part: string,
  all: readonly Gone[],
  gone: Set<string>,
  spans: Map<string, Gone[]>,
): void {
  const file = linksFile(part);
  if (!parts.names.includes(file)) return;
  const text = parts.text(part);
  const idsIn = (xml: string): string[] => [...xml.matchAll(USED)].map(([, id = '']) => id);
  let at = 0;
  let rest = '';
  for (const g of all) [rest, at] = [rest + text.slice(at, g.from), g.to];
  const stay = new Set(idsIn(rest + text.slice(at)));
  const ids = new Set(all.flatMap((g) => idsIn(text.slice(g.from, g.to))).filter((id) => !stay.has(id)));
  if (ids.size === 0) return;
  const links = parts.links(part);
  const others = new Set(
    parts.names
      .filter((n) => n.endsWith('.rels'))
      .map((n) => n.replace(/_rels\/([^/]*)\.rels$/, '$1'))
      .flatMap((p) => parts.links(p).filter((l) => p !== part || !ids.has(l.id)))
      .map((l) => l.part),
  );
  spans.set(file, [
    ...(spans.get(file) ?? []),
    ...[...parts.text(file).matchAll(RELATION)].flatMap((m) =>
      ids.has(attribute(m[1] ?? '', 'Id') ?? '') ? [{ from: m.index, to: m.index + m[0].length }] : [],
    ),
  ]);
  for (const l of links)
    if (ids.has(l.id) && !others.has(l.part) && parts.names.includes(l.part))
      for (const name of [l.part, linksFile(l.part)]) if (parts.names.includes(name)) gone.add(name);
}

const TYPES = '[Content_Types].xml';
const OF_SIGNATURES = /\/(?:digital-signature|metadata\/thumbnail)(?:\/|$)/;
/** The lines that speak of the parts that go: their relations from the root, and their kinds. */
function withoutWords(parts: Parts, gone: ReadonlySet<string>, spans: Map<string, Gone[]>): void {
  if (gone.size === 0) return;
  const cut = (file: string, of: RegExp, goes: (tag: string, attributes: string) => boolean): void => {
    if (!parts.names.includes(file) || gone.has(file)) return;
    const all = [...parts.text(file).matchAll(of)].flatMap((m) =>
      goes(m[1] ?? '', m[2] ?? '') ? [{ from: m.index, to: m.index + m[0].length }] : [],
    );
    if (all.length > 0) spans.set(file, merged([...(spans.get(file) ?? []), ...all]));
  };
  cut('_rels/.rels', /<(?:\w+:)?(Relationship)\s([^>]*?)(?:\/>|>\s*<\/(?:\w+:)?Relationship\s*>)/g, (_, a) =>
    OF_SIGNATURES.test(attribute(a, 'Type') ?? ''),
  );
  const left = parts.names.filter((n) => !gone.has(n));
  cut(
    TYPES,
    /<(?:\w+:)?(Override|Default)\s([^>]*?)(?:\/>|>\s*<\/(?:\w+:)?(?:Override|Default)\s*>)/g,
    (tag, a) => {
      if (tag === 'Override') return gone.has(plain(utf8(attribute(a, 'PartName') ?? '')).replace(/^\//, ''));
      const end = `.${attribute(a, 'Extension')?.toLowerCase() ?? ''}`;
      return (
        /digital-signature/.test(attribute(a, 'ContentType') ?? '') &&
        !left.some((n) => n.toLowerCase().endsWith(end))
      );
    },
  );
}
